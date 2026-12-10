import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { placementOf } from "../src/placement";
import { submitDraft } from "../src/submit-draft";
import { tenantObjectName, type TenantContext } from "../src/tenant";
import { DRAFT_TTL_MS, RATE_LIMIT, userStateFor, type Draft } from "../src/user-state";
import { loadFixture, sqlAs } from "./db";
import { callTool, connect, uniqueEmail, type Connection } from "./helpers";

// Step 11: per-user state in the UserState Durable Object.

const stubFor = (orgId: string, userId: string) => userStateFor(env.USER_STATE, { orgId, userId });

describe("UserState naming", () => {
  it("is named from the company and the user, so the same user ID in two companies never shares an object", async () => {
    expect(tenantObjectName({ orgId: "orgA", userId: "same-user" })).toBe("org:orgA:user:same-user");
    const inA = stubFor("orgA", "same-user");
    const inB = stubFor("orgB", "same-user");
    expect(inA.id.toString()).not.toBe(inB.id.toString());

    await inA.addToDraft({ customer_email: "a@example.pk", line: { product: "Tea", quantity: 2 } });
    expect((await inA.getDraft())?.lines).toEqual([{ product: "Tea", quantity: 2 }]);
    expect(await inB.getDraft()).toBeNull();
  });

  it("a user's own two companies are two objects too", () => {
    expect(stubFor("orgA", "u1").id.toString()).not.toBe(stubFor("orgA", "u2").id.toString());
  });
});

describe("rate limit", () => {
  it(`lets exactly ${RATE_LIMIT} of 30 truly simultaneous calls through`, async () => {
    const stub = stubFor("rate-org", "rate-user");
    const results = await Promise.all(Array.from({ length: 30 }, () => stub.hit()));
    expect(results.filter((r) => r.allowed)).toHaveLength(RATE_LIMIT);
    const refused = results.filter((r) => !r.allowed);
    expect(refused).toHaveLength(10);
    for (const r of refused) if (!r.allowed) expect(r.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("is a sliding window: calls older than a minute no longer count", async () => {
    const stub = stubFor("rate-org", "window-user");
    const start = 1_000_000;
    for (let i = 0; i < RATE_LIMIT; i++) expect((await stub.hit(start)).allowed).toBe(true);
    const full = await stub.hit(start + 30_000);
    expect(full).toEqual({ allowed: false, retryAfterSeconds: 30 });
    expect((await stub.hit(start + 60_001)).allowed).toBe(true);
  });
});

describe("alarm", () => {
  it("clears a draft untouched for 24 hours", async () => {
    const stub = stubFor("alarm-org", "old-draft");
    await stub.addToDraft({ line: { product: "Rice", quantity: 1 } }, Date.now() - DRAFT_TTL_MS - 1000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.getDraft()).toBeNull();
  });

  it("keeps a draft touched since, and sets the alarm again for its new deadline", async () => {
    const stub = stubFor("alarm-org", "fresh-draft");
    await stub.addToDraft({ line: { product: "Rice", quantity: 1 } });
    // Run the alarm early, as if it had been set by an older change.
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.setAlarm(Date.now() - 1);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.getDraft())?.lines).toHaveLength(1);
    const next = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    expect(next).toBeGreaterThan(Date.now() + DRAFT_TTL_MS - 60_000);
  });
});

describe("draft order tools", () => {
  let ali: Connection;
  const draftOf = async (c: Connection) => (await callTool(c.token, "view_draft", {})).result.structuredContent as Draft;

  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("draft"), name: "Draft Ali", signUp: true });
    await loadFixture(ali.orgId);
  });

  it("builds a draft over several calls, merging the same product", async () => {
    expect((await draftOf(ali)).lines).toEqual([]);
    await callTool(ali.token, "add_to_draft", { product: "Tea", quantity: 2 });
    await callTool(ali.token, "add_to_draft", { product: "tea", quantity: 3 });
    const reply = await callTool(ali.token, "add_to_draft", { customer: "asim@example.pk" });
    expect(reply.result.content[0].text).toContain("asim@example.pk");
    expect(await draftOf(ali)).toMatchObject({ customer_email: "asim@example.pk", lines: [{ product: "Tea", quantity: 5 }] });
  });

  it("finds the customer by name as well as email, and never guesses between two", async () => {
    // Users name customers ("it's for Hassan Stores"); no tool shows their email.
    const byName = await callTool(ali.token, "add_to_draft", { customer: "asim" });
    expect(byName.result.isError).toBeFalsy();
    expect(byName.result.structuredContent.customer_email).toBe("asim@example.pk");
    const byPart = await callTool(ali.token, "add_to_draft", { customer: "Bin" });
    expect(byPart.result.structuredContent.customer_email).toBe("bina@example.pk");

    await sqlAs("owner", ali.orgId, "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Asim Traders', 'traders@example.pk', 'Quetta')", [ali.orgId]);
    // An exact name still wins over a longer one that contains it.
    const exact = await callTool(ali.token, "add_to_draft", { customer: "Asim" });
    expect(exact.result.structuredContent.customer_email).toBe("asim@example.pk");
    // Two partial fits: the tool names both and changes nothing.
    const ambiguous = await callTool(ali.token, "add_to_draft", { customer: "asi" });
    expect(ambiguous.result.isError).toBe(true);
    expect(ambiguous.result.content[0].text).toMatch(/Asim.*Asim Traders|Asim Traders.*Asim/);
    expect((await draftOf(ali)).customer_email).toBe("asim@example.pk");

    const unknown = await callTool(ali.token, "add_to_draft", { customer: "Nobody Store" });
    expect(unknown.result.isError).toBe(true);
    // Hosts cache tool schemas, so a client may still send the old field name.
    const oldField = await callTool(ali.token, "add_to_draft", { customer_email: "bina@example.pk" });
    expect(oldField.result.isError).toBeFalsy();
    expect(oldField.result.structuredContent.customer_email).toBe("bina@example.pk");
    await callTool(ali.token, "add_to_draft", { customer: "Asim" });
    // Errors changed nothing: the next tests build on this draft (Asim, 5 Tea).
    expect(await draftOf(ali)).toMatchObject({ customer_email: "asim@example.pk", lines: [{ product: "Tea", quantity: 5 }] });
  });

  it("keeps the draft when the order can't be saved, then saves it once fixed", async () => {
    await callTool(ali.token, "add_to_draft", { product: "No Such Product", quantity: 1 });
    const failed = await callTool(ali.token, "submit_draft", {});
    expect(failed.result.isError).toBe(true);
    expect(failed.result.content[0].text).toMatch(/draft was kept/);
    expect((await draftOf(ali)).lines).toHaveLength(2);

    await callTool(ali.token, "clear_draft", {});
    await callTool(ali.token, "add_to_draft", { customer: "asim@example.pk", product: "Tea", quantity: 4 });
    const [before] = await sqlAs<{ n: number }>("owner", ali.orgId, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [ali.orgId]);
    const saved = await callTool(ali.token, "submit_draft", {});
    expect(saved.result.isError).toBeFalsy();
    expect(saved.result.structuredContent.lines).toEqual([expect.objectContaining({ product: "Tea", quantity: 4 })]);
    const [after] = await sqlAs<{ n: number }>("owner", ali.orgId, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [ali.orgId]);
    expect(after.n).toBe(before.n + 1);
    // Cleared only after the save, and a second submit finds nothing to save.
    expect((await draftOf(ali)).lines).toEqual([]);
    expect((await callTool(ali.token, "submit_draft", {})).result.isError).toBe(true);
  });

  it("two simultaneous submits place the order once", async () => {
    await callTool(ali.token, "add_to_draft", { customer: "bina@example.pk", product: "Tea", quantity: 1 });
    const [before] = await sqlAs<{ n: number }>("owner", ali.orgId, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [ali.orgId]);
    const replies = await Promise.all([callTool(ali.token, "submit_draft", {}, 1), callTool(ali.token, "submit_draft", {}, 2)]);
    expect(replies.filter((r) => !r.result.isError)).toHaveLength(1);
    const [after] = await sqlAs<{ n: number }>("owner", ali.orgId, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [ali.orgId]);
    expect(after.n).toBe(before.n + 1);
  });

  it("another user in the same company has their own, empty draft", async () => {
    await callTool(ali.token, "add_to_draft", { product: "Tea", quantity: 1 });
    const other = await connect({ email: uniqueEmail("draft-other"), name: "Other", signUp: true });
    expect((await draftOf(other)).lines).toEqual([]);
  });
});

// Audit fix D: the order commits in Neon and the draft is cleared in the Durable
// Object, two separate systems. A crash between them used to leave the draft
// behind, and a retry (once the submit lock expired) placed the order again.
describe("draft submission across a crash after the commit", () => {
  let sara: Connection;
  let ctx: TenantContext;
  const orderCount = async () => (await sqlAs<{ n: number }>("owner", sara.orgId, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [sara.orgId]))[0].n;
  const newestRef = async () =>
    (await sqlAs<{ order_ref: string }>("owner", sara.orgId, "SELECT order_ref FROM orders WHERE org_id = $1 ORDER BY order_id DESC LIMIT 1", [sara.orgId]))[0].order_ref;
  /** The submit lock expires, as it would after a minute. */
  const expireLock = (stub: ReturnType<typeof stubFor>) =>
    runInDurableObject(stub, async (_instance, state) => {
      const lock = await state.storage.get<{ token: string; until: number }>("submit");
      if (lock) await state.storage.put("submit", { ...lock, until: 0 });
    });

  beforeAll(async () => {
    sara = await connect({ email: uniqueEmail("crash"), name: "Crash Sara", signUp: true });
    await loadFixture(sara.orgId);
    ctx = { orgId: sara.orgId, userId: sara.userId, role: "admin", requestId: "t", scopes: [], ...(await placementOf(sara.orgId)) };
  });

  it("a crash right after the commit, then a retry after the lock expires: exactly one order, and the retry returns it", async () => {
    await callTool(sara.token, "add_to_draft", { customer: "asim@example.pk", product: "Tea", quantity: 3 });
    const stub = stubFor(sara.orgId, sara.userId);
    const before = await orderCount();

    // The Worker dies right after the commit: nothing after that point runs.
    await expect(submitDraft(ctx, stub, { afterCommit: async () => { throw new Error("simulated crash"); } })).rejects.toThrow("simulated crash");
    expect(await orderCount()).toBe(before + 1);
    const saved = await newestRef();
    expect((await stub.getDraft())?.lines).toHaveLength(1); // the clean-up never ran

    // While the lock holds, a retry is refused and saves nothing.
    const early = await callTool(sara.token, "submit_draft", {});
    expect(early.result.isError).toBe(true);
    expect(await orderCount()).toBe(before + 1);

    await expireLock(stub);
    const retry = await callTool(sara.token, "submit_draft", {});
    expect(retry.result.isError, JSON.stringify(retry.result)).toBeFalsy();
    expect(retry.result.structuredContent).toMatchObject({ order_ref: saved, lines: [expect.objectContaining({ product: "Tea", quantity: 3 })] });
    expect(await orderCount()).toBe(before + 1);
    expect(await stub.getDraft()).toBeNull();
  }, 60_000);

  it("concurrent retries after the lock expired, racing in Neon: still exactly one order", async () => {
    await callTool(sara.token, "add_to_draft", { customer: "bina@example.pk", product: "Rice", quantity: 1 });
    const stub = stubFor(sara.orgId, sara.userId);
    const before = await orderCount();
    await expect(submitDraft(ctx, stub, { afterCommit: async () => { throw new Error("simulated crash"); } })).rejects.toThrow();
    await expireLock(stub);
    // Two retries, each claiming in turn while the other is still in Neon.
    const first = submitDraft(ctx, stub);
    await expireLock(stub);
    const second = submitDraft(ctx, stub);
    const outcomes = await Promise.all([first, second]);
    expect(await orderCount()).toBe(before + 1);
    const refs = outcomes.flatMap((o) => (o.ok ? [o.order.order_ref] : []));
    expect(new Set(refs).size).toBeLessThanOrEqual(1);
  }, 60_000);

  it("a draft changed after a submit that failed before committing is a new order, not the old one", async () => {
    await callTool(sara.token, "add_to_draft", { customer: "asim@example.pk", product: "No Such Product", quantity: 1 });
    const failed = await callTool(sara.token, "submit_draft", {});
    expect(failed.result.isError).toBe(true);
    await callTool(sara.token, "clear_draft", {});
    await callTool(sara.token, "add_to_draft", { customer: "asim@example.pk", product: "Tea", quantity: 2 });
    const before = await orderCount();
    expect((await callTool(sara.token, "submit_draft", {})).result.isError).toBeFalsy();
    expect(await orderCount()).toBe(before + 1);
  }, 60_000);
});

describe("rate limit through the tools", () => {
  it("refuses the 21st write in a minute with a clear retry time; read-only tools still work", async () => {
    const sara = await connect({ email: uniqueEmail("rate"), name: "Rate Sara", signUp: true });
    const replies = await Promise.all(
      Array.from({ length: 25 }, (_, i) => callTool(sara.token, "add_to_draft", { product: "Tea", quantity: 1 }, i + 1)),
    );
    const refused = replies.filter((r) => r.result.isError);
    expect(replies.length - refused.length).toBe(RATE_LIMIT);
    expect(refused).toHaveLength(5);
    expect(refused[0].result.content[0].text).toMatch(/Rate limit reached: at most 20 changes per user per minute\. Nothing was done\. Wait \d+ seconds/);
    expect(refused[0].result._meta.retryAfterSeconds).toBeGreaterThan(0);
    // Exactly 20 were added, and reading still works.
    const view = await callTool(sara.token, "view_draft", {});
    expect(view.result.isError).toBeFalsy();
    expect(view.result.structuredContent.lines).toEqual([{ product: "Tea", quantity: RATE_LIMIT }]);
    // Every write tool is limited, not only the draft ones.
    expect((await callTool(sara.token, "update_company_settings", { currency: "USD" })).result.content[0].text).toMatch(/Rate limit reached/);
  });
});
