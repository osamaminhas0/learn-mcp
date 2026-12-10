import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkWebhookUrl,
  consumeEvents,
  currentMembers,
  deliverToSubscribers,
  orderEventId,
  parseSecret,
  publishPending,
  relayOutbox,
  signWebhook,
  thresholdEventId,
  type EventOccurrence,
} from "../src/events";
import { userStateFor } from "../src/user-state";
import { loadFixture, sqlAs } from "./db";
import { callTool, connect, db, mcpRequest, rpc, uniqueEmail, type Connection } from "./helpers";

// Webhook deliveries go through the real queue, a few seconds after the commit.
vi.setConfig({ testTimeout: 60_000 });

// Step 15: business events on the MCP Events extension (io.modelcontextprotocol/events).
// Everything runs for real in the local Workers runtime: the outbox in Postgres,
// the EVENTS queue and its consumer, and the UserState objects. The only stand-in
// is the webhook RECEIVER: outgoing fetches to *.receiver.example.net are answered
// by the fake below, which echoes verification challenges and records events.
//
// The fixture company has February 2026 = 300 PKR (Rice list 100, Tea list 50).

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON-RPC replies vary by method */

const SECRET = `whsec_${btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))}`;

interface Received {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** The fake webhook receivers: what they got, and how each host answers. */
const received: Received[] = [];
const behaviour = new Map<string, "ok" | "no-echo" | "fail-500" | "gone" | "redirect">();
const realFetch = globalThis.fetch;

function installReceiver() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (!url.hostname.endsWith(".receiver.example.net")) return realFetch(input, init);
    const body = String(init?.body ?? "");
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const mode = behaviour.get(url.hostname) ?? "ok";
    const parsed = JSON.parse(body);
    if (parsed.type === "verification") {
      return mode === "no-echo" ? Response.json({ ok: true }) : Response.json({ challenge: parsed.challenge });
    }
    if (mode === "fail-500") return new Response("down", { status: 500 });
    if (mode === "gone") return new Response("gone", { status: 410 });
    if (mode === "redirect") return new Response(null, { status: 302, headers: { location: "https://169.254.169.254/" } });
    received.push({ url: url.href, headers, body });
    return new Response("ok");
  });
}

const eventsTo = (url: string) => received.filter((r) => r.url === url).map((r) => JSON.parse(r.body) as EventOccurrence);

const subscribe = (who: Connection, url: string, name = "order.created", args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  rpc(who.token, "events/subscribe", { name, arguments: args, delivery: { mode: "webhook", url, secret: SECRET }, ...extra });

const poll = (who: Connection, params: Record<string, unknown>) => rpc(who.token, "events/poll", { arguments: {}, ...params });

const outbox = (orgId: string) =>
  sqlAs<{ event_id: string; name: string; data: any; caused_by: string }>("owner", orgId, "SELECT event_id, name, data, caused_by FROM event_outbox WHERE org_id = $1 ORDER BY seq", [orgId]);

const published = async (orgId: string, eventId: string) =>
  (await sqlAs<{ published_by: string; delivered_to: number }>("owner", orgId, "SELECT published_by, delivered_to FROM event_publications WHERE org_id = $1 AND event_id = $2", [orgId, eventId]))[0];

async function createOrder(who: Connection, quantity = 1, product = "Tea", order_date?: string) {
  const reply = await callTool(who.token, "create_order", { customer_email: "asim@example.pk", lines: [{ product, quantity }], ...(order_date ? { order_date } : {}) });
  expect(reply.result.isError, JSON.stringify(reply.result)).toBeFalsy();
  return reply.result.structuredContent as { order_ref: string; total: number; order_date: string };
}

describe("Events: the extension's surface", () => {
  let ali: Connection;

  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("events-ali"), name: "Ali Events", signUp: true });
    await loadFixture(ali.orgId);
  });

  it("advertises the Events extension, and lists the two events with poll and webhook delivery", async () => {
    const discover = await rpc(ali.token, "server/discover", {});
    expect(discover.result.capabilities.extensions["io.modelcontextprotocol/events"]).toEqual({ listChanged: false });
    const list = await rpc(ali.token, "events/list", {});
    expect(list.result.events.map((e: any) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const e of list.result.events) {
      expect(e.delivery).toEqual(["poll", "webhook"]);
      expect(e.payloadSchema.type).toBe("object");
      // Small payloads: no email, phone or address field in either event.
      expect(Object.keys(e.payloadSchema.properties).join(",")).not.toMatch(/email|phone|address|city/);
    }
    expect(Object.keys(list.result.events[0].inputSchema.properties)).toEqual(["min_total"]);
  });

  it("push (events/stream) is not offered: method not found", async () => {
    const response = await mcpRequest(ali.token, "events/stream", { name: "order.created", arguments: {}, cursor: null });
    expect(((await response.json()) as any).error.code).toBe(-32601);
  });

  it("an unknown event is NotFound (-32023), and bad arguments or a forged cursor are InvalidParams", async () => {
    expect((await poll(ali, { name: "order.deleted", cursor: null })).error?.code).toBe(-32023);
    expect((await poll(ali, { name: "order.created", arguments: { min_total: -5 }, cursor: null })).error?.code).toBe(-32602);
    expect((await poll(ali, { name: "sales.threshold_reached", arguments: { month: "2026-01" }, cursor: null })).error?.code).toBe(-32602);
    expect((await poll(ali, { name: "order.created", cursor: "c1.not-a-number" })).error?.code).toBe(-32602);
  });
});

describe("Events: the outbox", () => {
  let ali: Connection;

  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("outbox-ali"), name: "Ali Outbox", signUp: true });
    await loadFixture(ali.orgId);
  });

  it("create_order writes order.created in the SAME transaction: small payload, deterministic ID", async () => {
    const order = await createOrder(ali, 2);
    const events = await outbox(ali.orgId);
    const event = events.find((e) => e.event_id === orderEventId(order.order_ref))!;
    expect(event.name).toBe("order.created");
    expect(event.data).toEqual({ order_ref: order.order_ref, order_date: order.order_date, customer_name: "Asim", total: 100, currency: "PKR" });
    expect(event.caused_by).toBe(ali.userId);
    // No personal data beyond the customer's business name.
    expect(JSON.stringify(event.data)).not.toMatch(/@|Karachi/);
  });

  it("a rolled-back order leaves no event behind", async () => {
    const before = (await outbox(ali.orgId)).length;
    const reply = await callTool(ali.token, "create_order", { customer_email: "asim@example.pk", lines: [{ product: "Tea", quantity: 1 }, { product: "No Such Thing", quantity: 1 }] });
    expect(reply.result.isError).toBe(true);
    expect((await outbox(ali.orgId)).length).toBe(before);
  });

  it("sales.threshold_reached fires ONCE when a month first reaches the playbook target", async () => {
    // February 2026 already has 300 PKR. Target 350: the next 100-PKR February order crosses it.
    const set = await callTool(ali.token, "update_company_playbook", { monthly_sales_target: 350 });
    expect(set.result.isError, JSON.stringify(set.result)).toBeFalsy();
    await createOrder(ali, 1, "Tea", "2026-02-21"); // 350: reaches it exactly
    await createOrder(ali, 1, "Tea", "2026-02-22"); // 400: still above, no second event
    const thresholds = (await outbox(ali.orgId)).filter((e) => e.name === "sales.threshold_reached");
    expect(thresholds).toHaveLength(1);
    expect(thresholds[0].event_id).toBe(thresholdEventId("2026-02"));
    expect(thresholds[0].data).toEqual({ month: "2026-02", total: 350, threshold: 350, currency: "PKR" });
  });

  it("orders below the target, or with no playbook target, fire no threshold event", async () => {
    await createOrder(ali, 1, "Tea", "2026-01-15"); // January: 230 + 50 = 280, under 350
    expect((await outbox(ali.orgId)).filter((e) => e.event_id === thresholdEventId("2026-01"))).toHaveLength(0);
  });
});

describe("Events: polling (events/poll) and the list_recent_events fallback", () => {
  let ali: Connection;

  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("poll-ali"), name: "Ali Poll", signUp: true });
    await loadFixture(ali.orgId);
  });

  it("cursor null starts from now; later events come back after that cursor, filtered by arguments", async () => {
    const start = await poll(ali, { name: "order.created", cursor: null });
    expect(start.result).toMatchObject({ resultType: "complete", events: [], truncated: false, hasMore: false });
    expect(start.result.cursor).toMatch(/^c1\.\d+$/);
    expect(start.result.nextPollMs).toBe(30_000);

    const small = await createOrder(ali, 1); // 50 PKR
    const big = await createOrder(ali, 3, "Rice"); // 300 PKR

    const all = await poll(ali, { name: "order.created", cursor: start.result.cursor });
    expect(all.result.events.map((e: any) => e.data.order_ref)).toEqual([small.order_ref, big.order_ref]);
    const first = all.result.events[0];
    expect(first).toMatchObject({ eventId: orderEventId(small.order_ref), name: "order.created" });
    expect(Date.parse(first.timestamp)).not.toBeNaN();

    const onlyBig = await poll(ali, { name: "order.created", arguments: { min_total: 200 }, cursor: start.result.cursor });
    expect(onlyBig.result.events.map((e: any) => e.data.order_ref)).toEqual([big.order_ref]);
  });

  it("a fresh event can come back on the next poll (at least once), never skipped: the cursor waits for it to settle", async () => {
    const start = await poll(ali, { name: "order.created", cursor: null });
    const order = await createOrder(ali, 1);
    const once = await poll(ali, { name: "order.created", cursor: start.result.cursor });
    expect(once.result.events.map((e: any) => e.data.order_ref)).toContain(order.order_ref);
    // Not settled yet, so the cursor did not move past it...
    expect(once.result.cursor).toBe(start.result.cursor);
    // ...and polling again returns it again, with the same eventId to drop the copy by.
    const again = await poll(ali, { name: "order.created", cursor: once.result.cursor });
    expect(again.result.events.map((e: any) => e.eventId)).toContain(orderEventId(order.order_ref));
  });

  it("maxEvents pages (hasMore), and maxAgeMs reports what it hid (truncated)", async () => {
    const paged = await poll(ali, { name: "order.created", cursor: "c1.0", maxEvents: 1 });
    expect(paged.result.events).toHaveLength(1);
    expect(paged.result.hasMore).toBe(true);
    // Make one of this company's events look a day old, then ask for the last hour only.
    await sqlAs("superuser", null, "UPDATE event_outbox SET occurred_at = now() - interval '1 day' WHERE seq = (SELECT min(seq) FROM event_outbox WHERE org_id = $1)", [ali.orgId]);
    const recent = await poll(ali, { name: "order.created", cursor: "c1.0", maxAgeMs: 3_600_000 });
    expect(recent.result.truncated).toBe(true);
  });

  it("list_recent_events returns the newest events with a next step: a report for a reached target", async () => {
    await callTool(ali.token, "update_company_playbook", { monthly_sales_target: 100 });
    await createOrder(ali, 1, "Tea", "2026-03-03"); // March: 0 + 50 -> under 100
    await createOrder(ali, 1, "Rice", "2026-03-04"); // 150 -> reaches 100
    const reply = await callTool(ali.token, "list_recent_events", { limit: 5 });
    const events = reply.result.structuredContent.events as any[];
    expect(events[0]).toMatchObject({
      name: "sales.threshold_reached",
      data: { month: "2026-03", total: 150, threshold: 100 },
      next: { tool: "generate_sales_report", arguments: { from_month: "2026-03", to_month: "2026-03" } },
    });
    expect(events[1]).toMatchObject({ name: "order.created", next: { tool: "list_orders", arguments: { from: "2026-03-04", to: "2026-03-05" } } });
    expect(reply.result.content[0].text).toMatch(/sales\.threshold_reached 2026-03: total 150 PKR reached the target of 100 PKR/);

    const onlyThresholds = await callTool(ali.token, "list_recent_events", { name: "sales.threshold_reached" });
    expect((onlyThresholds.result.structuredContent.events as any[]).every((e) => e.name === "sales.threshold_reached")).toBe(true);
  });
});

describe("Events: webhook subscriptions", () => {
  let ali: Connection;
  let colleague: Connection;

  beforeAll(async () => {
    installReceiver();
    ali = await connect({ email: uniqueEmail("hook-ali"), name: "Ali Hooks", signUp: true });
    await loadFixture(ali.orgId);
    const other = await connect({ email: uniqueEmail("hook-colleague"), name: "Colleague", signUp: true });
    await db()
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID(), ali.orgId, other.userId, new Date().toISOString())
      .run();
    colleague = await connect({ email: other.email, pickOrgId: ali.orgId });
  });
  afterAll(() => vi.restoreAllMocks());
  beforeEach(() => behaviour.clear());

  it("checks the URL itself: https only, port 443, no credentials, no IP literal, no local or internal names", () => {
    for (const bad of [
      "http://hooks.receiver.example.net/x",
      "https://hooks.receiver.example.net:8443/x",
      "https://user:pw@hooks.receiver.example.net/x",
      "https://127.0.0.1/x",
      "https://10.0.0.5/x",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/x",
      "https://[fd00::1]/x",
      "https://0x7f000001/x",
      "https://localhost/x",
      "https://db.internal/x",
      "https://printer.local/x",
      "https://intranet/x",
      "https://learn-mcp-step-17.example.workers.dev/mcp",
      "not a url",
    ]) {
      expect(checkWebhookUrl(bad, "learn-mcp-step-17.example.workers.dev"), bad).not.toBeNull();
    }
    expect(checkWebhookUrl("https://hooks.receiver.example.net/stockroom", "learn-mcp-step-17.example.workers.dev")).toBeNull();
    expect(parseSecret("whsec_short")).toBeNull();
    expect(parseSecret(SECRET)?.length).toBe(32);
  });

  it("refuses a bad URL or secret with InvalidParams, and stores nothing", async () => {
    expect((await subscribe(ali, "https://10.0.0.5/hook")).error?.code).toBe(-32602);
    const badSecret = await rpc(ali.token, "events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: "https://a.receiver.example.net/h", secret: "nope" } });
    expect(badSecret.error?.code).toBe(-32602);
    const push = await rpc(ali.token, "events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "push", url: "https://a.receiver.example.net/h", secret: SECRET } });
    expect(push.error?.code).toBe(-32026);
    expect(await userStateFor(env.USER_STATE, ali).listSubscriptions()).toEqual([]);
  });

  it("an endpoint that does not echo the verification challenge gets nothing (CallbackEndpointError)", async () => {
    behaviour.set("noecho.receiver.example.net", "no-echo");
    const reply = await subscribe(ali, "https://noecho.receiver.example.net/hook");
    expect(reply.error?.code).toBe(-32027);
    expect(reply.error?.data).toEqual({ reason: "challenge_failed" });
    expect(await userStateFor(env.USER_STATE, ali).listSubscriptions()).toEqual([]);
  });

  it("subscribes, delivers a new order through the real queue, signed (Standard Webhooks), and records the publication", async () => {
    const url = "https://ali.receiver.example.net/hooks/orders";
    const reply = await subscribe(ali, url);
    expect(reply.error, JSON.stringify(reply)).toBeUndefined();
    expect(reply.result.id).toMatch(/^sub_[0-9a-f]{32}$/);
    expect(Date.parse(reply.result.refreshBefore) - Date.now()).toBeGreaterThan(55 * 60_000); // the default hour
    expect(reply.result.deliveryStatus).toEqual({ active: true, lastDeliveryAt: null, lastError: null });
    // Renewing is an idempotent upsert: same ID, no second verification needed.
    expect((await subscribe(ali, url)).result.id).toBe(reply.result.id);

    const order = await createOrder(ali, 2);
    await vi.waitFor(() => expect(eventsTo(url).map((e) => e.data.order_ref)).toContain(order.order_ref), { timeout: 30_000, interval: 250 });

    const delivery = received.find((r) => r.url === url && r.body.includes(order.order_ref))!;
    const event = JSON.parse(delivery.body);
    expect(event).toMatchObject({ eventId: orderEventId(order.order_ref), name: "order.created", data: { total: 100, customer_name: "Asim" } });
    expect(event.cursor).toMatch(/^c1\.\d+$/);
    expect(delivery.headers["x-mcp-subscription-id"]).toBe(reply.result.id);
    expect(delivery.headers["webhook-id"]).toMatch(/^msg_[0-9a-f]{32}$/);
    // The receiver can check the signature with the shared secret, over the raw body.
    const expected = await signWebhook(parseSecret(SECRET)!, delivery.headers["webhook-id"], Number(delivery.headers["webhook-timestamp"]), delivery.body);
    expect(delivery.headers["webhook-signature"]).toBe(expected);

    await vi.waitFor(async () => expect(await published(ali.orgId, orderEventId(order.order_ref))).toEqual({ published_by: "publisher", delivered_to: 1 }), { timeout: 10_000 });
  });

  it("a duplicate delivery is ignored: the same event fanned out again sends nothing more", async () => {
    const url = "https://dupes.receiver.example.net/hook";
    await subscribe(ali, url);
    const event: EventOccurrence = { eventId: "evt_order_DUPLICATE-TEST", name: "order.created", timestamp: new Date().toISOString(), data: { order_ref: "DUPLICATE-TEST", total: 10 }, cursor: null };
    const members = await currentMembers(ali.orgId);
    await deliverToSubscribers(ali.orgId, members, event);
    expect(eventsTo(url).filter((e) => e.eventId === event.eventId)).toHaveLength(1);
    // The queue redelivers, or the relay races the publisher: nothing goes out twice.
    expect((await deliverToSubscribers(ali.orgId, members, event)).delivered).toBe(0);
    await Promise.all([deliverToSubscribers(ali.orgId, members, event), deliverToSubscribers(ali.orgId, members, event)]);
    expect(eventsTo(url).filter((e) => e.eventId === event.eventId)).toHaveLength(1);
  });

  it("min_total narrows what a subscription receives", async () => {
    const url = "https://big.receiver.example.net/hook";
    await subscribe(ali, url, "order.created", { min_total: 250 });
    const small = await createOrder(ali, 1); // 50
    const big = await createOrder(ali, 3, "Rice"); // 300
    await vi.waitFor(() => expect(eventsTo(url).map((e) => e.data.order_ref)).toContain(big.order_ref), { timeout: 30_000, interval: 250 });
    expect(eventsTo(url).map((e) => e.data.order_ref)).not.toContain(small.order_ref);
  });

  it("each member's subscription is their own, and a removed member gets nothing more", async () => {
    const url = "https://colleague.receiver.example.net/hook";
    expect((await subscribe(colleague, url)).error).toBeUndefined();
    const first = await createOrder(ali, 1);
    await vi.waitFor(() => expect(eventsTo(url).map((e) => e.data.order_ref)).toContain(first.order_ref), { timeout: 30_000, interval: 250 });

    // The colleague is removed from the company. Their object still holds the
    // subscription, but fan-out asks only CURRENT members (read from D1 right now).
    await db().prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(colleague.userId, ali.orgId).run();
    const second = await createOrder(ali, 1);
    await vi.waitFor(async () => expect(await published(ali.orgId, orderEventId(second.order_ref))).toBeDefined(), { timeout: 30_000, interval: 250 });
    expect(eventsTo(url).map((e) => e.data.order_ref)).not.toContain(second.order_ref);
  });

  // Audit fix C: the member list was read ONCE for a whole fan-out, so a member
  // removed while it ran still got the events that came after the removal.
  it("membership is re-checked right before EACH send: a member removed mid-fan-out gets nothing after the removal", async () => {
    const late = await connect({ email: uniqueEmail("hook-late"), name: "Late", signUp: true });
    await db()
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID(), ali.orgId, late.userId, new Date().toISOString())
      .run();
    const lateConn = await connect({ email: late.email, browser: late.browser, pickOrgId: ali.orgId });
    const aliUrl = "https://first.receiver.example.net/hook";
    const lateUrl = "https://late.receiver.example.net/hook";
    expect((await subscribe(ali, aliUrl)).error).toBeUndefined();
    expect((await subscribe(lateConn, lateUrl)).error).toBeUndefined();

    const members = [ali.userId, late.userId]; // read before the fan-out starts, as publishPending does
    const event: EventOccurrence = { eventId: `evt_order_MIDFAN-${crypto.randomUUID()}`, name: "order.created", timestamp: new Date().toISOString(), data: { order_ref: "MIDFAN", total: 10 }, cursor: null };
    // A deterministic pause: the removal lands during the FIRST send, to Ali.
    const sentTo: string[] = [];
    const fetcher = async (input: string, init: RequestInit) => {
      sentTo.push(input);
      if (input === aliUrl) await db().prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(late.userId, ali.orgId).run();
      return new Response("ok");
    };
    const outcome = await deliverToSubscribers(ali.orgId, members, event, fetcher);
    expect(sentTo).toContain(aliUrl);
    expect(sentTo).not.toContain(lateUrl);
    expect(outcome.delivered).toBe(sentTo.length);
  });

  it("a failing webhook: not published, the queue message retries, then the relay delivers it under its service identity", async () => {
    const url = "https://flaky.receiver.example.net/hook";
    await subscribe(ali, url);
    behaviour.set("flaky.receiver.example.net", "fail-500");
    // Write an order straight into the outbox's company with the queue out of the way:
    // the publisher's own attempt runs here, by hand.
    const order = await createOrder(ali, 1);
    const fake = { id: "m1", timestamp: new Date(), body: { envelope: { orgId: ali.orgId, userId: ali.userId, requestId: "r1" } }, attempts: 1, ack: vi.fn(), retry: vi.fn() };
    await consumeEvents({ queue: "learn-mcp-step-17-events", messages: [fake] } as unknown as MessageBatch<unknown>);
    // Either this call or the real consumer met the 500: the event is not published yet.
    expect(await published(ali.orgId, orderEventId(order.order_ref))).toBeUndefined();
    const status = (await userStateFor(env.USER_STATE, ali).listSubscriptions()).find((s) => s.url === url)!;
    expect(status.last_error).toBe("http_5xx");
    expect(status.active).toBe(true); // a 5xx is worth retrying

    behaviour.set("flaky.receiver.example.net", "ok");
    await relayOutbox({ minAgeMs: 0 });
    expect(eventsTo(url).map((e) => e.data.order_ref)).toContain(order.order_ref);
    expect((await published(ali.orgId, orderEventId(order.order_ref)))?.published_by).toBe("relay");
  });

  it("a redirect is never followed, and a 410 Gone ends the subscription", async () => {
    const redirectUrl = "https://redirect.receiver.example.net/hook";
    const goneUrl = "https://gone.receiver.example.net/hook";
    await subscribe(ali, redirectUrl);
    await subscribe(ali, goneUrl);
    behaviour.set("redirect.receiver.example.net", "redirect");
    behaviour.set("gone.receiver.example.net", "gone");
    const event: EventOccurrence = { eventId: "evt_order_REDIRECT-TEST", name: "order.created", timestamp: new Date().toISOString(), data: { order_ref: "REDIRECT-TEST", total: 1 }, cursor: null };
    await deliverToSubscribers(ali.orgId, [ali.userId], event);
    const subs = await userStateFor(env.USER_STATE, ali).listSubscriptions();
    const redirected = subs.find((s) => s.url === redirectUrl)!;
    expect(redirected.active).toBe(false); // switched off: the receiver's configuration is wrong
    expect(redirected.last_error).toBe("http_4xx");
    expect(subs.find((s) => s.url === goneUrl)).toBeUndefined();
    // Nothing was fetched from the redirect target.
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([input]) => String(input).includes("169.254.169.254"))).toBe(false);
  });

  it("unsubscribe removes it (and a second unsubscribe is NotFound)", async () => {
    const url = "https://bye.receiver.example.net/hook";
    await subscribe(ali, url);
    const params = { name: "order.created", arguments: {}, delivery: { url } };
    expect((await rpc(ali.token, "events/unsubscribe", params)).result).toMatchObject({ resultType: "complete" });
    expect((await rpc(ali.token, "events/unsubscribe", params)).error?.code).toBe(-32023);
  });

  it("publishPending is a no-op when everything is already published", async () => {
    await relayOutbox({ minAgeMs: 0 });
    expect((await publishPending(ali.orgId, "relay", { minAgeMs: 0 })).published).toBe(0);
  });
});

describe("Events: tenant isolation", () => {
  let a: Connection;
  let b: Connection;

  beforeAll(async () => {
    installReceiver();
    a = await connect({ email: uniqueEmail("events-a"), name: "Events A", signUp: true });
    await loadFixture(a.orgId);
    b = await connect({ email: uniqueEmail("events-b"), name: "Events B", signUp: true });
    await loadFixture(b.orgId);
  });
  afterAll(() => vi.restoreAllMocks());

  it("company B never receives company A's events: not by poll, not by webhook, not in list_recent_events", async () => {
    const bUrl = "https://company-b.receiver.example.net/hook";
    expect((await subscribe(b, bUrl)).error).toBeUndefined();
    const bStart = await poll(b, { name: "order.created", cursor: "c1.0" });
    const aOrder = await createOrder(a, 1);
    const bOrder = await createOrder(b, 1);

    // B's webhook gets B's order...
    await vi.waitFor(() => expect(eventsTo(bUrl).map((e) => e.data.order_ref)).toContain(bOrder.order_ref), { timeout: 30_000, interval: 250 });
    // ...and once A's event is published (fanned out), B's webhook still never had it.
    await vi.waitFor(async () => expect(await published(a.orgId, orderEventId(aOrder.order_ref))).toBeDefined(), { timeout: 30_000, interval: 250 });
    expect(eventsTo(bUrl).map((e) => e.data.order_ref)).not.toContain(aOrder.order_ref);

    // Polling from position 0 (before every company's events) shows B only B's.
    const bPoll = await poll(b, { name: "order.created", cursor: "c1.0", maxEvents: 100 });
    const refs = bPoll.result.events.map((e: any) => e.data.order_ref);
    expect(refs).toContain(bOrder.order_ref);
    expect(refs).not.toContain(aOrder.order_ref);
    expect(refs).not.toContain("DEMO-SECRET-1");
    expect(bStart.result.events.map((e: any) => e.data.order_ref)).not.toContain("DEMO-SECRET-1");

    const bRecent = await callTool(b.token, "list_recent_events", { limit: 50 });
    expect(JSON.stringify(bRecent.result)).not.toContain(aOrder.order_ref);
  });

  it("the same webhook URL in two companies is two separate subscriptions", async () => {
    const url = "https://shared.receiver.example.net/hook";
    const subA = await subscribe(a, url);
    const subB = await subscribe(b, url);
    expect(subA.result.id).not.toBe(subB.result.id);
    // B unsubscribing touches only B's.
    await rpc(b.token, "events/unsubscribe", { name: "order.created", arguments: {}, delivery: { url } });
    expect((await userStateFor(env.USER_STATE, a).listSubscriptions()).map((s) => s.url)).toContain(url);
  });

  it("a cursor copied from another company still reads only the caller's own events", async () => {
    const aStart = await poll(a, { name: "order.created", cursor: null });
    const aOrder = await createOrder(a, 1);
    const withACursor = await poll(b, { name: "order.created", cursor: aStart.result.cursor });
    expect(withACursor.result.events.map((e: any) => e.data.order_ref)).not.toContain(aOrder.order_ref);
  });
});
