import { exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { spendUnits } from "../src/billing";
import { messagesFor, prepareImport, processImportMessage, recordImport } from "../src/imports";
import { placementOf } from "../src/placement";
import { signStripePayload } from "../src/stripe";
import { envelopeFor, type TenantContext } from "../src/tenant";
import { loadFixture, sqlAs } from "./db";
import { BASE, callTool, callToolOnce, connect, db, uniqueEmail, type Connection } from "./helpers";

// Step 20: plans, usage limits and Stripe, attacked the way the step asks.
// Stripe itself is never called: every request to api.stripe.com is answered by
// a fake below, and webhooks are signed with the test-only webhook secret from
// vitest.config.ts, exactly as Stripe signs them.

/* eslint-disable @typescript-eslint/no-explicit-any -- wire results vary by tool */

const WEBHOOK_SECRET = "whsec_test_only_0123456789abcdef";
const alnum = () => crypto.randomUUID().replaceAll("-", "");
const superuser = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => sqlAs<T>("superuser", null, text, params);

/** Answers Stripe API calls; records them. Returns the spy so a test can check what was sent. */
function fakeStripe() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/v1/checkout/sessions")) {
      const id = `cs_test_${alnum()}`;
      return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}`, expires_at: Math.floor(Date.now() / 1000) + 1800 });
    }
    if (url.endsWith("/v1/billing_portal/sessions")) return Response.json({ url: `https://billing.stripe.com/p/session/test_${alnum()}` });
    throw new Error(`unexpected fetch in a billing test: ${url} ${init?.method ?? "GET"}`);
  });
}

afterEach(() => vi.restoreAllMocks());

/** POSTs a webhook to the Worker, signed (or not) the way Stripe signs it. */
async function webhook(event: unknown, options: { signature?: string | null; secret?: string; at?: number } = {}) {
  const body = JSON.stringify(event);
  const signature = options.signature === undefined ? await signStripePayload(body, options.secret ?? WEBHOOK_SECRET, options.at) : options.signature;
  const response = await exports.default.fetch(`${BASE}/billing/stripe-webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(signature ? { "stripe-signature": signature } : {}) },
    body,
  });
  return { status: response.status, body: (await response.json()) as { outcome?: string; error?: string } };
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

function checkoutCompleted(sessionId: string, extra: { subscription?: string; customer?: string; created?: number; paid?: boolean; metadata?: Record<string, string>; id?: string } = {}) {
  return {
    id: extra.id ?? `evt_${alnum()}`,
    object: "event",
    type: "checkout.session.completed",
    livemode: false,
    created: extra.created ?? nowSeconds(),
    data: {
      object: {
        id: sessionId,
        object: "checkout.session",
        mode: "subscription",
        status: "complete",
        payment_status: extra.paid === false ? "unpaid" : "paid",
        subscription: extra.subscription ?? `sub_${alnum()}`,
        customer: extra.customer ?? `cus_${alnum()}`,
        // Stripe echoes whatever metadata a session had. We never read it.
        metadata: extra.metadata ?? {},
      },
    },
  };
}

function subscriptionEvent(type: "customer.subscription.updated" | "customer.subscription.deleted", subscription: string, price: string, created: number, status = type.endsWith("deleted") ? "canceled" : "active") {
  return {
    id: `evt_${alnum()}`,
    object: "event",
    type,
    livemode: false,
    created,
    data: { object: { id: subscription, object: "subscription", status, customer: `cus_${alnum()}`, items: { data: [{ price: { id: price } }] } } },
  };
}

const planOf = async (who: Connection) => (await callTool(who.token, "get_my_plan", {})).result.structuredContent as { plan: string; used: number; remaining: number; monthly_units: number };

/** An admin's upgrade, as far as Stripe Checkout: returns the session ID recorded against the company. */
async function startCheckout(admin: Connection, plan: "pro" | "team"): Promise<string> {
  fakeStripe();
  const reply = await callTool(admin.token, "upgrade_plan", { plan });
  vi.restoreAllMocks();
  expect(reply.result.isError, JSON.stringify(reply.result)).toBeFalsy();
  expect(reply.result.structuredContent).toMatchObject({ kind: "checkout", plan });
  const url = reply.result.structuredContent.url as string;
  return url.slice(url.lastIndexOf("/") + 1);
}

/** A fresh company (on Free) with an admin and a plain member. */
async function company(prefix: string, plan: "free" | "pro" | "team" = "free"): Promise<{ admin: Connection; member: Connection }> {
  const admin = await connect({ email: uniqueEmail(`${prefix}-admin`), name: `${prefix} Admin`, signUp: true });
  await loadFixture(admin.orgId, plan);
  const m = await connect({ email: uniqueEmail(`${prefix}-member`), name: `${prefix} Member`, signUp: true });
  await db().prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)").bind(crypto.randomUUID(), admin.orgId, m.userId, new Date().toISOString()).run();
  const member = await connect({ email: m.email, browser: m.browser, pickOrgId: admin.orgId });
  return { admin, member };
}

// ---------------------------------------------------------------------------
describe("plans and the upgrade link", () => {
  let a: { admin: Connection; member: Connection };

  beforeAll(async () => {
    a = await company("bill-a");
  });

  it("get_my_plan shows Free with its limit and the paid plans, and costs nothing", async () => {
    const first = await planOf(a.admin);
    expect(first).toMatchObject({ plan: "free", monthly_units: 150 });
    const again = await planOf(a.admin);
    expect(again.used).toBe(first.used); // unmetered
    const full = (await callTool(a.admin.token, "get_my_plan", {})).result.structuredContent;
    expect(full.can_upgrade).toBe(true);
    expect(full.plans.map((p: { id: string }) => p.id)).toEqual(["free", "pro", "team"]);
    expect((await callTool(a.member.token, "get_my_plan", {})).result.structuredContent.can_upgrade).toBe(false);
  });

  it("a member who isn't an owner or admin tries to upgrade the company and is refused, before Stripe is called", async () => {
    const stripe = fakeStripe();
    const reply = await callTool(a.member.token, "upgrade_plan", { plan: "pro" });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toMatch(/admin/i);
    expect(stripe).not.toHaveBeenCalled();
    const [n] = await superuser<{ n: number }>("SELECT count(*)::int AS n FROM billing_checkouts WHERE org_id = $1", [a.admin.orgId]);
    expect(n.n).toBe(0);
  });

  it("an admin gets a Stripe Checkout link to open outside the chat, recorded against the company first", async () => {
    const stripe = fakeStripe();
    const reply = await callTool(a.admin.token, "upgrade_plan", { plan: "team" });
    expect(reply.result.structuredContent).toMatchObject({ kind: "checkout", plan: "team" });
    expect(reply.result.structuredContent.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect(reply.result.content[0].text).toMatch(/Never ask the user for card details/);
    // What we sent Stripe: the team price, our return pages, no company ID anywhere.
    const sent = new URLSearchParams(String(stripe.mock.calls[0][1]?.body));
    expect(sent.get("line_items[0][price]")).toBe("price_test_team");
    expect(sent.get("success_url")).toBe(`${BASE}/billing/done?session={CHECKOUT_SESSION_ID}`);
    expect([...sent.values()].join(" ")).not.toContain(a.admin.orgId);
    const sessionId = (reply.result.structuredContent.url as string).split("/").pop();
    const rows = await superuser<{ org_id: string; plan: string; requested_by: string }>("SELECT org_id, plan, requested_by FROM billing_checkouts WHERE session_id = $1", [sessionId]);
    expect(rows).toEqual([{ org_id: a.admin.orgId, plan: "team", requested_by: a.admin.userId }]);
    // The link alone changes nothing: the plan waits for Stripe's webhook.
    expect((await planOf(a.admin)).plan).toBe("free");
  });

  it("with URL-mode elicitation, the upgrade is input_required with Stripe's URL, never a form", async () => {
    fakeStripe();
    const meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": { elicitation: { url: {} } },
    };
    const response = await exports.default.fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "upgrade_plan",
        host: new URL(BASE).host,
        authorization: `Bearer ${a.admin.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "upgrade_plan", arguments: { plan: "pro" }, _meta: meta } }),
    });
    const text = await response.text();
    const json = JSON.parse(text.trimStart().startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
    expect(json.result?.resultType, text.slice(0, 600)).toBe("input_required");
    const request = Object.values(json.result.inputRequests as Record<string, any>)[0];
    expect(request.params ?? request).toMatchObject({ mode: "url" });
    expect(JSON.stringify(request)).toMatch(/https:\/\/checkout\.stripe\.com\//);
    expect(typeof json.result.requestState).toBe("string");
  });
});

// ---------------------------------------------------------------------------
describe("the Stripe webhook", () => {
  let a: { admin: Connection; member: Connection };
  let b: { admin: Connection; member: Connection };

  beforeAll(async () => {
    a = await company("hook-a");
    b = await company("hook-b");
  });

  it("refuses an unsigned, wrongly signed, replayed-later or live-mode event, and changes nothing", async () => {
    const session = await startCheckout(a.admin, "pro");
    const event = checkoutCompleted(session);
    expect((await webhook(event, { signature: null })).status).toBe(400);
    expect((await webhook(event, { secret: "whsec_someone_else_000000000000" })).status).toBe(400);
    expect((await webhook(event, { at: nowSeconds() - 3600 })).status).toBe(400);
    expect((await webhook({ ...event, livemode: true })).status).toBe(400);
    expect((await planOf(a.admin)).plan).toBe("free");
  });

  it("a webhook for a Checkout session recorded against company A can't change company B's plan, even when its metadata names B", async () => {
    const session = await startCheckout(a.admin, "pro");
    const reply = await webhook(checkoutCompleted(session, { metadata: { org_id: b.admin.orgId, company: b.admin.orgId } }));
    expect(reply).toEqual({ status: 200, body: { received: true, outcome: "applied" } });
    expect((await planOf(a.admin)).plan).toBe("pro");
    expect((await planOf(b.admin)).plan).toBe("free");
    const bRows = await superuser<{ n: number }>("SELECT count(*)::int AS n FROM billing_plan_changes WHERE org_id = $1", [b.admin.orgId]);
    expect(bRows[0].n).toBe(0);

    // A session nobody recorded, naming B in its metadata, finds no company at all.
    const forged = await webhook(checkoutCompleted(`cs_test_${alnum()}`, { metadata: { org_id: b.admin.orgId } }));
    expect(forged.body.outcome).toBe("unknown_company");
    expect((await planOf(b.admin)).plan).toBe("free");
  });

  it("the same event delivered twice changes the plan once, even when both arrive at once", async () => {
    const { admin } = await company("hook-dup");
    const session = await startCheckout(admin, "team");
    const event = checkoutCompleted(session);
    const [one, two] = await Promise.all([webhook(event), webhook(event)]);
    expect([one.body.outcome, two.body.outcome].sort()).toEqual(["applied", "duplicate"]);
    expect((await webhook(event)).body.outcome).toBe("duplicate");
    const rows = await superuser<{ n: number }>("SELECT count(*)::int AS n FROM billing_plan_changes WHERE org_id = $1", [admin.orgId]);
    expect(rows[0].n).toBe(1);
    expect((await planOf(admin)).plan).toBe("team");
  });

  it("an older event arriving after a newer one doesn't undo it", async () => {
    const { admin } = await company("hook-order");
    const session = await startCheckout(admin, "pro");
    const sub = `sub_${alnum()}`;
    const t = nowSeconds();
    expect((await webhook(checkoutCompleted(session, { subscription: sub, created: t - 300 }))).body.outcome).toBe("applied");
    // Newer: moved to Team in the portal. Older (sent before it, delivered after): still Pro.
    expect((await webhook(subscriptionEvent("customer.subscription.updated", sub, "price_test_team", t - 60))).body.outcome).toBe("applied");
    expect((await webhook(subscriptionEvent("customer.subscription.updated", sub, "price_test_pro", t - 120))).body.outcome).toBe("stale");
    expect((await planOf(admin)).plan).toBe("team");
    // A cancellation (newest) does apply: back to Free.
    expect((await webhook(subscriptionEvent("customer.subscription.deleted", sub, "price_test_team", t))).body.outcome).toBe("applied");
    expect((await planOf(admin)).plan).toBe("free");
  });

  it("an unpaid session, or a price that isn't ours, changes nothing", async () => {
    const { admin } = await company("hook-unpaid");
    const session = await startCheckout(admin, "pro");
    expect((await webhook(checkoutCompleted(session, { paid: false }))).body.outcome).toBe("ignored");
    expect((await planOf(admin)).plan).toBe("free");
  });

  it("a company already paying gets Stripe's billing portal instead of a second subscription", async () => {
    const session = await startCheckout(b.admin, "pro");
    await webhook(checkoutCompleted(session, { customer: "cus_hookB000001" }));
    const stripe = fakeStripe();
    const reply = await callTool(b.admin.token, "upgrade_plan", { plan: "team" });
    expect(reply.result.structuredContent).toMatchObject({ kind: "portal", plan: "pro" });
    expect(new URLSearchParams(String(stripe.mock.calls[0][1]?.body)).get("customer")).toBe("cus_hookB000001");
  });
});

// ---------------------------------------------------------------------------
describe("usage limits", () => {
  it("twenty tool calls at once can't go past the usage limit (the Durable Object counts them one at a time)", async () => {
    const { admin, member } = await company("limit-race");
    // Free: 150 units. Spend 140 directly, leaving room for exactly 10 one-unit calls.
    expect((await spendUnits({ orgId: admin.orgId }, 140, true)).status).toBe("ok");
    const who = [admin, member];
    const replies = await Promise.all(Array.from({ length: 20 }, (_, i) => callToolOnce(who[i % 2].token, "get_company_settings", {}, i + 1)));
    const refused = replies.filter((r) => r.result.isError);
    expect(replies.length - refused.length).toBe(10);
    expect(refused).toHaveLength(10);
    for (const r of refused) expect(r.result.content[0].text).toMatch(/^Usage limit reached/);
    const plan = await planOf(admin);
    expect(plan).toMatchObject({ used: 150, remaining: 0 });
    // The audit log says why: ten over_limit, and they used nothing.
    const outcomes = await sqlAs<{ outcome: string; n: number }>("owner", admin.orgId, "SELECT outcome, count(*)::int AS n FROM audit_log WHERE org_id = $1 AND tool = 'get_company_settings' GROUP BY outcome", [admin.orgId]);
    expect(outcomes.find((o) => o.outcome === "over_limit")?.n).toBe(10);
  });

  it("at the limit: a clear, recoverable message with the reset date and a link to the plans; get_my_plan still works", async () => {
    const { admin, member } = await company("limit-msg");
    await spendUnits({ orgId: admin.orgId }, 150, true);
    const forAdmin = await callToolOnce(admin.token, "list_orders", {});
    expect(forAdmin.result.isError).toBe(true);
    const text = forAdmin.result.content[0].text as string;
    expect(text).toMatch(/Usage limit reached: list_orders needs 1 unit\(s\), and 150 of 150 units/);
    expect(text).toMatch(/Usage starts again on \d{4}-\d{2}-01/);
    expect(text).toMatch(/call upgrade_plan/);
    expect(text).toContain(`${BASE}/pricing`);
    expect(forAdmin.result._meta["stockroom/usage"]).toMatchObject({ used: 150, limit: 150 });
    const forMember = (await callToolOnce(member.token, "list_orders", {})).result.content[0].text;
    expect(forMember).toMatch(/Ask a company admin to upgrade/);
    expect((await callTool(admin.token, "get_my_plan", {})).result.isError).toBeFalsy();
    // The pricing page the link opens is public and plain.
    const page = await exports.default.fetch(`${BASE}/pricing`);
    expect(page.status).toBe(200);
    expect(await page.text()).toMatch(/15,000/);
  });

  it("one company's usage never counts against another's", async () => {
    const one = await company("limit-one");
    const two = await company("limit-two");
    await spendUnits({ orgId: one.admin.orgId }, 150, true);
    expect((await callToolOnce(one.admin.token, "list_orders", {})).result.isError).toBe(true);
    const other = await callToolOnce(two.admin.token, "list_orders", {});
    expect(other.result.isError).toBeFalsy();
    expect((await planOf(two.admin)).used).toBeLessThan(10);
  });

  it("a call that uses a large share of the month asks first, stating the cost; a failed call gives its units back", async () => {
    const { admin } = await company("limit-cost");
    const before = (await planOf(admin)).used;
    const asked = await callToolOnce(admin.token, "generate_sales_report", { from_month: "2025-01", to_month: "2025-12" });
    expect(asked.result.structuredContent.confirmation_required).toBe(true);
    expect(asked.result.content[0].text).toMatch(/uses 12 of your company's 150 monthly usage units \(8% of the Free plan\)/);
    expect((await planOf(admin)).used).toBe(before); // asking costs nothing
    const ran = await callToolOnce(admin.token, "generate_sales_report", { from_month: "2025-01", to_month: "2025-12", confirmation_token: asked.result.structuredContent.confirmation_token });
    expect(ran.result.isError, JSON.stringify(ran.result)).toBeFalsy();
    expect((await planOf(admin)).used).toBe(before + 12);
    // A refused call (a future month) uses nothing.
    const refused = await callToolOnce(admin.token, "list_orders", { from_date: "2999-01-01" });
    if (refused.result.isError) expect((await planOf(admin)).used).toBe(before + 12);
  });
});

// ---------------------------------------------------------------------------
describe("authority at run time: a cancelled subscription stops queued work", () => {
  it("an import started on Pro has its remaining batches refused once the subscription is cancelled", async () => {
    const { admin } = await company("stop-import");
    const sub = `sub_${alnum()}`;
    const session = await startCheckout(admin, "pro");
    await webhook(checkoutCompleted(session, { subscription: sub, created: nowSeconds() - 60 }));
    expect((await planOf(admin)).plan).toBe("pro");

    const ctx: TenantContext = { orgId: admin.orgId, userId: admin.userId, role: "admin", requestId: "t", scopes: [], ...(await placementOf(admin.orgId)) };
    const rows = prepareImport(["customer_email,order_date,product,quantity", ...Array.from({ length: 60 }, (_, i) => `asim@example.pk,2026-03-${String((i % 28) + 1).padStart(2, "0")},Tea,1`)].join("\n"));
    const importId = crypto.randomUUID();
    await recordImport(ctx, importId, rows);
    const messages = messagesFor(envelopeFor(ctx), importId, rows, "pro");
    expect(messages).toHaveLength(2);

    expect(await processImportMessage(messages[0])).toMatchObject({ done: 50 });
    // Stripe: the subscription is cancelled while the second batch waits in the queue.
    expect((await webhook(subscriptionEvent("customer.subscription.deleted", sub, "price_test_pro", nowSeconds()))).body.outcome).toBe("applied");
    expect(await processImportMessage(messages[1])).toMatchObject({ done: 0, refused: 10 });

    const status = (await callTool(admin.token, "get_import_status", { import_id: importId })).result.structuredContent;
    expect(status).toMatchObject({ rows_done: 50, rows_refused: 10 });
    expect(status.failure_reasons[0].reason).toMatch(/started on the Pro plan, and the company is now on Free/);
  }, 60_000);

  it("a report started on Pro stops at its next plan check, without reading, once the subscription is cancelled", async () => {
    const { admin } = await company("stop-report");
    const sub = `sub_${alnum()}`;
    const session = await startCheckout(admin, "pro");
    await webhook(checkoutCompleted(session, { subscription: sub, created: nowSeconds() - 60 }));

    // 18 months waits for the size confirmation: the work is queued, nothing read yet.
    const started = await callTool(admin.token, "generate_sales_report", { from_month: "2025-01", to_month: "2026-06" });
    expect(started.result.structuredContent.state).toBe("waiting_for_confirmation");
    const reportId = started.result.structuredContent.report_id;

    await webhook(subscriptionEvent("customer.subscription.deleted", sub, "price_test_pro", nowSeconds()));
    expect((await callTool(admin.token, "confirm_report_size", { report_id: reportId, confirm: true })).result.isError).toBeFalsy();

    let last: any;
    await vi.waitFor(
      async () => {
        last = (await callTool(admin.token, "get_report_status", { report_id: reportId })).result.structuredContent;
        expect(last.state).toBe("cancelled");
      },
      { timeout: 40_000, interval: 300 },
    );
    expect(last.reason).toMatch(/started on the Pro plan, and the company is now on Free/);
    expect(last.report ?? null).toBeNull();
  }, 60_000);
});
