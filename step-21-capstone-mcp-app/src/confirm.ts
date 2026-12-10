import {
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  type CallToolResult,
  type InputRequiredResult,
  type RequestStateCodec,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant";

// Step 16: confirmations for destructive or irreversible tools.
//
// A destructive tool never runs on the model's say-so alone. The first call
// changes nothing. It answers in one of two ways:
//
//   1. Elicitation (clients that declare the elicitation capability). The tool
//      returns input_required with a form that says exactly what will happen and
//      asks the user to TYPE a word or an ID. The client shows the form, then
//      retries the same tools/call with the user's answer in inputResponses and
//      our requestState echoed back.
//   2. The two-call fallback (clients without elicitation). The tool returns a
//      summary plus a sealed confirmation_token. The model shows the summary to
//      the user, and only after they agree calls the tool again with the token.
//
// The server is stateless, so the confirmation's context travels through the
// client. It is SIGNED (HMAC-SHA256 with the CONFIRM_SECRET Wrangler secret) by
// the SDK's createRequestStateCodec, and refused if anything about it changed:
//
//   bind (checked by the codec, constant time):  "stockroom-confirm", the company and the user
//   payload (signed; checked by checkState):     the tool name and a SHA-256 of the arguments
//   expiry (checked by the codec):               CONFIRM_TTL_SECONDS after it was minted
//
// So a confirmation is refused if it is missing, edited, expired, for another
// tool, for other arguments, or replayed by another user or another company.
// The codec SIGNS but does not encrypt: the client can read the payload, so it
// holds only a tool name and a hash, never data or secrets.

/** How long a confirmation stays valid. Long enough to read a form, short enough to be useless later. */
export const CONFIRM_TTL_SECONDS = 300;

/** The key of our one elicitation request inside inputRequests / inputResponses. */
export const CONFIRM_KEY = "confirm";

/** The fallback argument every destructive tool accepts on its second call. */
export const confirmationTokenArg = z
  .string()
  .min(10)
  .max(2000)
  .optional()
  .describe(
    "Leave this out on the first call. If the first call returned a confirmation_token, show the user the summary it gave, and only once they agree call again with the same arguments plus this token.",
  );

/** What the signed state carries. */
export interface ConfirmState {
  v: 1;
  tool: string;
  /** SHA-256 (hex) of the tool's arguments, without confirmation_token. */
  args: string;
}

/**
 * The codec for ONE request's caller. bind returns exactly this string:
 *   "stockroom-confirm\0org:<orgId>\0user:<userId>"
 * The codec stores only an HMAC tag of it, so no ID appears on the wire.
 */
export function confirmationCodec(ctx: Pick<TenantContext, "orgId" | "userId">, secret: string, ttlSeconds = CONFIRM_TTL_SECONDS): RequestStateCodec<ConfirmState> {
  return createRequestStateCodec<ConfirmState>({
    key: secret,
    ttlSeconds,
    bind: () => bindValue(ctx),
  });
}

export const bindValue = (ctx: Pick<TenantContext, "orgId" | "userId">) => `stockroom-confirm\0org:${ctx.orgId}\0user:${ctx.userId}`;

/** JSON with sorted keys, so the same arguments always hash the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The arguments' fingerprint. confirmation_token is left out: it is not part of WHAT is confirmed. */
export async function argsDigest(args: Record<string, unknown>): Promise<string> {
  const { confirmation_token: _ignored, ...rest } = args;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(rest)));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Did the client declare form-mode elicitation on this request? */
export function clientSupportsElicitation(extra: unknown): boolean {
  const req = (extra as { mcpReq?: { envelope?: Record<string, unknown>; _meta?: Record<string, unknown> } } | undefined)?.mcpReq;
  const key = "io.modelcontextprotocol/clientCapabilities";
  const declared = (req?.envelope?.[key] ?? req?._meta?.[key]) as { elicitation?: { form?: unknown; url?: unknown } } | undefined;
  const elicitation = declared?.elicitation;
  if (!elicitation || typeof elicitation !== "object") return false;
  // An empty elicitation object means form mode (the spec's backwards-compatible default).
  return elicitation.form !== undefined || elicitation.url === undefined;
}

/**
 * Step 20: did the client declare URL-mode elicitation? Only then may a tool
 * return input_required with a link (Stripe Checkout) for the client to open
 * outside the chat; every other client gets the plain link in the result.
 */
export function clientSupportsUrlElicitation(extra: unknown): boolean {
  const req = (extra as { mcpReq?: { envelope?: Record<string, unknown>; _meta?: Record<string, unknown> } } | undefined)?.mcpReq;
  const key = "io.modelcontextprotocol/clientCapabilities";
  const declared = (req?.envelope?.[key] ?? req?._meta?.[key]) as { elicitation?: { url?: unknown } } | undefined;
  return !!declared?.elicitation && typeof declared.elicitation === "object" && declared.elicitation.url !== undefined;
}

/** What the user is asked to confirm. */
export interface Confirmation {
  /** One or two sentences saying exactly what will happen. */
  summary: string;
  /** The word or ID the user must type, e.g. the member's email or "CANCEL". */
  word: string;
}

export type Gate = { proceed: true } | { proceed: false; result: CallToolResult | InputRequiredResult };

/** Compares what the user typed with the word: trimmed, case-insensitive. */
const typedMatches = (typed: unknown, word: string) => typeof typed === "string" && typed.trim().toLowerCase() === word.trim().toLowerCase();

const stop = (text: string): Gate => ({ proceed: false, result: { isError: true, content: [{ type: "text", text }] } });

/**
 * The gate every destructive tool calls AFTER its permission check and BEFORE it
 * changes anything. Returns { proceed: true } only for a confirmed call.
 */
export async function confirmFirst(
  codec: RequestStateCodec<ConfirmState>,
  tool: string,
  args: Record<string, unknown>,
  extra: unknown,
  confirmation: Confirmation,
): Promise<Gate> {
  const digest = await argsDigest(args);
  const sctx = extra as ServerContext;
  const matches = (s: ConfirmState | undefined) => !!s && s.v === 1 && s.tool === tool && s.args === digest;

  // (a) A retry after the elicitation form. The SDK has ALREADY run codec.verify
  // on requestState (MAC, expiry, bind) before this handler: a tampered, expired
  // or other-user state never gets here, it is answered with -32602.
  const state = sctx?.mcpReq?.requestState?.<ConfirmState>();
  if (state !== undefined) {
    if (typeof state === "string" || !matches(state)) {
      return stop(`Refused: that confirmation was for a different action or different details. Nothing was changed. Call ${tool} again to ask the user afresh.`);
    }
    const answer = inputResponse(sctx.mcpReq.inputResponses, CONFIRM_KEY);
    if (answer.kind === "elicit") {
      if (answer.action !== "accept") {
        const text = "The user did not confirm, so nothing was changed.";
        return { proceed: false, result: { content: [{ type: "text", text }], structuredContent: { confirmation_required: false, summary: text } } };
      }
      if (typedMatches(answer.content?.confirm_text, confirmation.word)) return { proceed: true };
      return stop(`Refused: what the user typed did not match "${confirmation.word}", so nothing was changed. Call ${tool} again to ask once more.`);
    }
    // A valid state but no answer: ask again below.
  }

  // (b) The two-call fallback: the second call carries the token from the first.
  const token = typeof args.confirmation_token === "string" ? args.confirmation_token : undefined;
  if (token !== undefined) {
    let sealed: ConfirmState;
    try {
      sealed = await codec.verify(token, sctx);
    } catch {
      return stop(`Refused: the confirmation_token is not valid (it was changed, it has expired after ${CONFIRM_TTL_SECONDS / 60} minutes, or it belongs to another user). Nothing was changed. Call ${tool} again without it to get a new one.`);
    }
    if (!matches(sealed)) {
      return stop(`Refused: that confirmation_token was issued for a different action or different details. Nothing was changed. Call ${tool} again without it to get a new one.`);
    }
    return { proceed: true };
  }

  // (c) The first call: ask, and change nothing.
  const sealed = await codec.mint({ v: 1, tool, args: digest }, sctx);
  if (clientSupportsElicitation(extra)) {
    return {
      proceed: false,
      result: inputRequired({
        inputRequests: {
          [CONFIRM_KEY]: inputRequired.elicit({
            message: `${confirmation.summary}\n\nTo confirm, type ${confirmation.word} below.`,
            // Only a plain confirmation word: never a password, token or payment detail.
            requestedSchema: {
              type: "object",
              properties: {
                confirm_text: { type: "string", title: `Type ${confirmation.word} to confirm`, maxLength: 200 },
              },
              required: ["confirm_text"],
            },
          }),
        },
        requestState: sealed,
      }),
    };
  }
  return {
    proceed: false,
    result: {
      content: [
        {
          type: "text",
          text:
            `Not done yet: this needs the user's confirmation. ${confirmation.summary}\n` +
            `Show the user exactly this and ask them to confirm. Only if they agree, call ${tool} again with the same arguments plus confirmation_token "${sealed}". ` +
            `The token is valid for ${CONFIRM_TTL_SECONDS / 60} minutes, for these exact arguments and this user only. If they do not agree, do nothing.`,
        },
      ],
      structuredContent: { confirmation_required: true, summary: confirmation.summary, confirmation_token: sealed, expires_in_seconds: CONFIRM_TTL_SECONDS },
    },
  };
}
