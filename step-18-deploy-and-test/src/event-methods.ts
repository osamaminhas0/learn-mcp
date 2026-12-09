import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  checkWebhookUrl,
  currentCursor,
  decodeCursor,
  EVENT_ERRORS,
  EVENT_NAMES,
  EVENT_TYPES,
  EVENTS_EXTENSION,
  MAX_POLL_EVENTS,
  parseArgs,
  parseSecret,
  pollEvents,
  subscriptionId,
  verifyEndpoint,
  type EventArgs,
  type EventName,
  type Fetcher,
} from "./events";
import type { TenantContext } from "./tenant";
import { userStateFor } from "./user-state";
import { READ_SCOPE } from "./auth-config";

// The Events extension's methods (step 15), registered on the per-request server
// beside the tools. Every method runs as the CALLER: their company and user come
// from the verified token (the tenant context), never from params, so a poll
// reads only their company's outbox and a subscription lands in their own
// UserState object. There is no method that names another company or user.
//
//   events/list          the two event types, their arguments and payloads
//   events/poll          events after a cursor (cursor null = start from now)
//   events/subscribe     a webhook subscription, after a verification handshake
//   events/unsubscribe   removes it
// events/stream (push) is not registered, so it answers -32601 Method not found.

/** Default and longest webhook subscription lifetime. The client renews before refreshBefore. */
export const DEFAULT_TTL_MS = 60 * 60 * 1000;
export const MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const eventName = z.enum(EVENT_NAMES);
const maxAge = z.number().int().min(1000).max(30 * 24 * 60 * 60 * 1000);

const pollParams = z.object({
  name: z.string().max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().max(100).nullable().optional(),
  maxAgeMs: maxAge.optional(),
  maxEvents: z.number().int().min(1).max(MAX_POLL_EVENTS).optional(),
});

const subscribeParams = z.object({
  name: z.string().max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: z.object({ mode: z.string().max(20), url: z.string().max(2000), secret: z.string().max(200).optional() }),
  cursor: z.string().max(100).nullable().optional(),
  maxAgeMs: maxAge.optional(),
  ttlMs: z.number().int().min(60_000).nullable().optional(),
});

const unsubscribeParams = z.object({
  name: z.string().max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: z.object({ url: z.string().max(2000) }),
});

const invalid = (message: string) => new ProtocolError(ProtocolErrorCode.InvalidParams, message);

/** A known event name and its validated arguments, or the right JSON-RPC error. */
function resolveEvent(name: string, args: unknown): { name: EventName; args: EventArgs } {
  const known = eventName.safeParse(name);
  if (!known.success) throw new ProtocolError(EVENT_ERRORS.NotFound, `Unknown event "${name}". Call events/list for the events this server offers.`, { kind: "event" });
  const parsed = parseArgs(known.data, args);
  if (!parsed.ok) throw invalid(parsed.message);
  return { name: known.data, args: parsed.args };
}

/** The event types, with JSON Schemas made from the same Zod schemas the code uses. */
export function eventTypeList() {
  return EVENT_NAMES.map((name) => ({
    name,
    title: EVENT_TYPES[name].title,
    description: EVENT_TYPES[name].description,
    // Poll and webhook. Not push: see the note at the top of src/events.ts.
    delivery: ["poll", "webhook"],
    inputSchema: z.toJSONSchema(EVENT_TYPES[name].args),
    payloadSchema: z.toJSONSchema(EVENT_TYPES[name].data),
  }));
}

/** Registers the extension. `fetcher` is replaceable only so tests can stand in for a webhook receiver. */
export function attachEvents(server: McpServer, ctx: TenantContext, fetcher?: Fetcher): void {
  // listChanged false: the two event types are fixed, so the list never changes.
  server.server.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: { listChanged: false } } });

  // Step 16: events carry company data, so every method needs the read scope, the
  // same as the read-only tools. (These are extension methods, not tools, so the
  // tool wrapper's check doesn't cover them.)
  const needRead = () => {
    if (!ctx.scopes.includes(READ_SCOPE)) {
      throw new ProtocolError(EVENT_ERRORS.Forbidden, `This connection was not granted the "${READ_SCOPE}" permission. Connect the server again and allow it.`, { reason: "insufficient_scope" });
    }
  };

  server.server.setRequestHandler("events/list", { params: z.object({ cursor: z.string().max(100).optional() }).optional() }, async () => {
    needRead();
    return { resultType: "complete", events: eventTypeList() };
  });

  server.server.setRequestHandler("events/poll", { params: pollParams }, async (params) => {
    needRead();
    const { name, args } = resolveEvent(params.name, params.arguments);
    let cursor: number | null = null;
    if (params.cursor != null) {
      cursor = decodeCursor(params.cursor);
      if (cursor === null) throw invalid("That cursor is not one this server issued. Poll with cursor null to start from now.");
    }
    const result = await pollEvents(ctx, { name, args, cursor, maxAgeMs: params.maxAgeMs, maxEvents: params.maxEvents ?? 50 });
    return { resultType: "complete", ...result, nextPollMs: Number(env.EVENTS_POLL_MS) || 30_000 };
  });

  server.server.setRequestHandler("events/subscribe", { params: subscribeParams }, async (params) => {
    needRead();
    const { name, args } = resolveEvent(params.name, params.arguments);
    if (params.delivery.mode !== "webhook") {
      throw new ProtocolError(-32026, `events/subscribe is for webhook delivery only. For "${params.delivery.mode}", use events/poll.`, { reason: "unsupported_delivery" });
    }
    const problem = checkWebhookUrl(params.delivery.url, new URL(env.BETTER_AUTH_URL).hostname);
    if (problem) throw invalid(problem);
    const secret = params.delivery.secret ?? "";
    const secretBytes = parseSecret(secret);
    if (!secretBytes) throw invalid('delivery.secret must be "whsec_" followed by the base64 of 24 to 64 random bytes.');

    const id = await subscriptionId(ctx, params.delivery.url, name, args);
    const state = userStateFor(env.USER_STATE, ctx);
    // Step 16: a subscription makes this server call out to a URL, so it spends the
    // user's write rate limit like any change (src/user-state.ts).
    const rate = await state.hit(undefined, "write");
    if (!rate.allowed) throw new ProtocolError(EVENT_ERRORS.ResourceExhausted, `Rate limit reached. Try again in ${rate.retryAfterSeconds} seconds.`, { retryAfterSeconds: rate.retryAfterSeconds });
    // A NEW (user, URL, event) must prove it controls the URL before it gets anything.
    // A renewal of a subscription that already exists skips the handshake.
    if (!(await state.getSubscription(id))) {
      const verified = await verifyEndpoint(params.delivery.url, secretBytes, fetcher);
      if (!verified.ok) {
        throw new ProtocolError(EVENT_ERRORS.CallbackEndpointError, `The webhook endpoint failed verification: ${verified.reason}. Nothing was subscribed.`, { reason: "challenge_failed" });
      }
    }
    const ttl = params.ttlMs === null ? MAX_TTL_MS : Math.min(params.ttlMs ?? DEFAULT_TTL_MS, MAX_TTL_MS);
    const refreshBefore = Date.now() + ttl;
    const saved = await state.upsertSubscription({ id, name, arguments: args, url: params.delivery.url, secret, refresh_before: refreshBefore });
    if (!saved.ok) throw new ProtocolError(EVENT_ERRORS.ResourceExhausted, saved.message);
    return {
      resultType: "complete",
      id,
      refreshBefore: new Date(refreshBefore).toISOString(),
      // Webhooks start from now. A client that sent a cursor is told about the gap
      // (truncated) and can fill it with events/poll from that cursor.
      cursor: await currentCursor(ctx),
      truncated: params.cursor != null,
      deliveryStatus: saved.status,
    };
  });

  server.server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, async (params) => {
    needRead();
    const { name, args } = resolveEvent(params.name, params.arguments);
    const id = await subscriptionId(ctx, params.delivery.url, name, args);
    const removed = await userStateFor(env.USER_STATE, ctx).removeSubscription(id);
    if (!removed) throw new ProtocolError(EVENT_ERRORS.NotFound, "You have no subscription for that event, arguments and URL.", { kind: "subscription" });
    return { resultType: "complete" };
  });
}
