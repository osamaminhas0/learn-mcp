import { beforeAll, describe, expect, it } from "vitest";
import { checkVectors, cosine, splitRules, testEmbedVector, tokens, EMBEDDING_DIMENSIONS } from "../src/embed";
import { parseDocument } from "../src/search";
import standardDiscounts from "../policies/standard/discounts.md?raw";
import standardReturns from "../policies/standard/returns.md?raw";
import standardCredit from "../policies/standard/credit-terms.md?raw";
import enterpriseDiscounts from "../policies/enterprise/discounts.md?raw";
import { embedForTests, sqlAs } from "./db";
import { callTool, connect, db, uniqueEmail, type Connection } from "./helpers";

// Search by meaning, end to end through the MCP tools. The tests use the offline
// test embedder (EMBEDDER=test in vitest.config.ts), which matches shared words,
// not meaning, so these questions share words with their rules on purpose. How
// well the REAL model finds answers is measured by evals/retrieval.json instead.

describe("the embedding helpers", () => {
  it("splits a policy into one passage per numbered rule, keeping the rule numbers", () => {
    const { title, rules } = splitRules("# Delivery\n\n1. We deliver on weekdays.\n   Saturdays cost extra.\n2) Orders before noon ship today.\n");
    expect(title).toBe("Delivery");
    expect(rules).toEqual([
      { line: 1, content: "We deliver on weekdays. Saturdays cost extra." },
      { line: 2, content: "Orders before noon ship today." },
    ]);
  });

  it("refuses documents it can't cite: no numbers, repeated numbers, too long", () => {
    expect(() => parseDocument("We deliver on weekdays.")).toThrow(/numbered rules/);
    expect(() => parseDocument("1. a\n1. b")).toThrow(/same number/);
    expect(() => parseDocument("1. " + "x".repeat(20_001))).toThrow(/limit is 20000/);
    expect(() => parseDocument(Array.from({ length: 51 }, (_, i) => `${i + 1}. rule`).join("\n"))).toThrow(/limit is 50/);
  });

  it("the test embedder is deterministic, 1,024 numbers, unit length, and closer for shared words", () => {
    const v = testEmbedVector("Unopened goods can be returned within 14 days");
    expect(v).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(v).toEqual(testEmbedVector("Unopened goods can be returned within 14 days"));
    expect(Math.hypot(...v)).toBeCloseTo(1, 6);
    expect(tokens("Returns returned")).toEqual(["return", "return"]);
    const near = cosine(v, testEmbedVector("how many days to return unopened goods"));
    const far = cosine(v, testEmbedVector("late payment fee on invoices"));
    expect(near).toBeGreaterThan(far);
  });

  it("rejects a model answer that isn't 1,024 numbers per text", () => {
    expect(() => checkVectors([[1, 2, 3]], 1)).toThrow(/1024 numbers/);
    expect(() => checkVectors([new Array(1024).fill(0)], 2)).toThrow(/1 vectors for 2 texts/);
    expect(() => checkVectors([new Array(1024).fill(Number.NaN)], 1)).toThrow(/1024 numbers/);
  });
});

describe("search_sales_policy and add_policy_document", () => {
  let admin: Connection;
  let member: Connection;

  const ask = async (question: string) => (await callTool(member.token, "search_sales_policy", { question })).result;

  beforeAll(async () => {
    admin = await connect({ email: uniqueEmail("policy-admin"), name: "Policy Admin", signUp: true });
    // A second person joins the admin's company as a plain member, then connects to it.
    const own = await connect({ email: uniqueEmail("policy-member"), name: "Policy Member", signUp: true });
    await db()
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID(), admin.orgId, own.userId, new Date().toISOString())
      .run();
    member = await connect({ email: own.email, browser: own.browser, pickOrgId: admin.orgId });
    for (const [document_id, title, content] of [
      ["discounts", "Discount policy", standardDiscounts],
      ["returns", "Returns policy", standardReturns],
      ["credit-terms", "Credit terms", standardCredit],
    ]) {
      const reply = await callTool(admin.token, "add_policy_document", { document_id, title, content });
      expect(reply.result.isError, reply.result.content?.[0]?.text).toBeFalsy();
    }
  });

  it("an admin's document becomes one passage per rule, as version 1", async () => {
    const rows = await sqlAs<{ document_id: string; n: number }>(
      "owner", admin.orgId,
      "SELECT document_id, count(*)::int AS n FROM policy_passages WHERE org_id = $1 AND embedding IS NOT NULL GROUP BY document_id ORDER BY 1",
      [admin.orgId],
    );
    expect(rows).toEqual([{ document_id: "credit-terms", n: 5 }, { document_id: "discounts", n: 5 }, { document_id: "returns", n: 5 }]);
  });

  it("answers with the right rule first, and cites document and rule number", async () => {
    const cases: [string, string, number][] = [
      ["how many days does a customer have to return unopened goods", "returns", 1],
      ["what discount may sales staff give on an order without asking anyone", "discounts", 1],
      ["is there a late payment fee on overdue invoices", "credit-terms", 4],
    ];
    for (const [question, document, line] of cases) {
      const result = await ask(question);
      expect(result.structuredContent.abstained, question).toBe(false);
      expect(result.structuredContent.passages[0], question).toMatchObject({ document, line });
      expect(result.content[0].text).toContain(`${document} rule ${line}`);
    }
  });

  it("abstains when no policy covers the question, instead of guessing", async () => {
    const result = await ask("what colour should the delivery van be painted");
    expect(result.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(result.content[0].text).toMatch(/don't say|Do not guess/);
  });

  it("replacing a document adds version 2, and searches read only the newest version", async () => {
    const replaced = await callTool(admin.token, "add_policy_document", {
      document_id: "returns",
      title: "Returns policy",
      content: "1. Unopened goods can be returned within 21 days of delivery for a full credit note.",
    });
    expect(replaced.result.structuredContent).toMatchObject({ version: 2, rules: 1 });
    const result = await ask("how many days does a customer have to return unopened goods");
    const returns = result.structuredContent.passages.filter((p: { document: string }) => p.document === "returns");
    expect(returns.map((p: { text: string }) => p.text)).toEqual(["Unopened goods can be returned within 21 days of delivery for a full credit note."]);
    // Sending the same text again changes nothing.
    const again = await callTool(admin.token, "add_policy_document", {
      document_id: "returns",
      title: "Returns policy",
      content: "1. Unopened goods can be returned within 21 days of delivery for a full credit note.",
    });
    expect(again.result.structuredContent.version).toBe(2);
  });

  it("a member can search but can't add or replace policies (403), and nothing is saved", async () => {
    const reply = await callTool(member.token, "add_policy_document", { document_id: "sneaky", title: "Sneaky", content: "1. Everything is free." });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toMatch(/Forbidden \(403\)/);
    const rows = await sqlAs("owner", admin.orgId, "SELECT 1 FROM policy_documents WHERE org_id = $1 AND document_id = 'sneaky'", [admin.orgId]);
    expect(rows).toEqual([]);
  });

  it("a bad document is refused with a message saying how to fix it", async () => {
    const reply = await callTool(admin.token, "add_policy_document", { document_id: "delivery", title: "Delivery", content: "We deliver on weekdays." });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toMatch(/numbered rules/);
  });
});

describe("find_products", () => {
  let a: Connection;

  beforeAll(async () => {
    a = await connect({ email: uniqueEmail("products"), name: "Products", signUp: true });
    const owner = (text: string) => sqlAs("owner", a.orgId, text, [a.orgId]);
    await owner(`INSERT INTO categories (org_id, name) VALUES ($1, 'Grains')`);
    await owner(
      `INSERT INTO products (org_id, category_id, name, list_price, description)
       SELECT $1, category_id, v.name, v.price, v.description FROM categories,
         (VALUES ('Chakki Atta 10kg', 2200, 'Stone-ground whole wheat flour for making roti and chapati at home.'),
                 ('Basmati Rice 5kg', 1900, 'Long-grain aged basmati rice for biryani and pulao.')) v(name, price, description)
        WHERE org_id = $1`,
    );
    await embedForTests(a.orgId);
  });

  it("finds a product from what it is for, best match first, with its exact name", async () => {
    const reply = await callTool(a.token, "find_products", { description: "flour for making roti" });
    expect(reply.result.structuredContent.products[0]).toMatchObject({ product: "Chakki Atta 10kg", list_price: 2200 });
  });

  it("returns an empty list when nothing matches, and says so", async () => {
    const reply = await callTool(a.token, "find_products", { description: "spare tyres for a truck" });
    expect(reply.result.structuredContent.products).toEqual([]);
    expect(reply.result.content[0].text).toMatch(/No product matches/);
  });
});

describe("search on the dedicated tier", () => {
  it("a dedicated company searches its own database and gets its own rules", async () => {
    const b = await connect({ email: uniqueEmail("policy-ent"), name: "Policy Ent", signUp: true });
    await sqlAs("owner", b.orgId, "INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')", [b.orgId]);
    const added = await callTool(b.token, "add_policy_document", { document_id: "discounts", title: "Discount policy (Enterprise)", content: enterpriseDiscounts });
    expect(added.result.structuredContent).toMatchObject({ version: 1, rules: 5 });
    // Stored in the dedicated database, not the shared one.
    const shared = await sqlAs<{ n: number }>("superuser", null, "SELECT count(*)::int AS n FROM policy_passages WHERE org_id = $1", [b.orgId]);
    const dedicated = await sqlAs<{ n: number }>("superuser", null, "SELECT count(*)::int AS n FROM policy_passages WHERE org_id = $1", [b.orgId], { database: "enterprise" });
    expect([shared[0].n, dedicated[0].n]).toEqual([0, 5]);
    const reply = await callTool(b.token, "search_sales_policy", { question: "what discount may store staff give without asking anyone" });
    expect(reply.result.structuredContent.passages[0]).toMatchObject({ document: "discounts", line: 1 });
    expect(reply.result.structuredContent.passages[0].text).toMatch(/5%/);
  });
});
