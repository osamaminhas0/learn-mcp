import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { tenantObjectName } from "../src/tenant";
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
