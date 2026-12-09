import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { loadFixture, sqlAs } from "../db";
import { Browser, callTool, connect, mcpRequest, rpc, uniqueEmail, type Connection } from "../helpers";

// The cross-tenant suite (book lessons 18.13 and 19.12): two companies, one on
// each tier, and every way across the line we can think of. Every attempt must
// FAIL, so each test passes only when the other company stays out of reach.
//
//   A: a shared-tier company (rows in the shared database, under RLS)
//   B: a dedicated-tier company (its own database, standing in for its own Neon project)

/** B's data, unlike anything in A's fixture, so any leak is easy to spot. */
async function loadDedicatedFixture(orgId: string) {
  const owner = (text: string) => sqlAs("owner", orgId, text, [orgId], { database: "enterprise" });
  await owner(`INSERT INTO categories (org_id, name) VALUES ($1, 'Spices')`);
  await owner(`INSERT INTO products (org_id, category_id, name, list_price) SELECT $1, category_id, 'Saffron 10g', 900 FROM categories WHERE org_id = $1`);
  await owner(`INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Zara Enterprises', 'zara@enterprise.pk', 'Islamabad')`);
  await owner(`INSERT INTO orders (org_id, order_ref, customer_id, order_date) SELECT $1, 'E-1', customer_id, '2026-03-01' FROM customers WHERE org_id = $1`);
  await owner(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, o.order_id, p.product_id, 3, 900 FROM orders o JOIN products p ON p.org_id = o.org_id WHERE o.org_id = $1`,
  );
}

const B_MARKERS = ["Zara Enterprises", "zara@enterprise.pk", "Saffron 10g", "E-1", "Islamabad"];

describe("cross-tenant: a shared company (A) and a dedicated company (B)", () => {
  let a: Connection;
  let b: Connection;
  let browserA: Browser;
  /** Every reply A got, checked at the end for any trace of B. */
  const seenByA: string[] = [];
  const callA = async (name: string, args: Record<string, unknown>) => {
    const reply = await callTool(a.token, name, args);
    seenByA.push(JSON.stringify(reply));
    return reply;
  };

  beforeAll(async () => {
    browserA = new Browser();
    a = await connect({ email: uniqueEmail("tenancy-a"), name: "Tenancy A", signUp: true, browser: browserA });
    await loadFixture(a.orgId);
    b = await connect({ email: uniqueEmail("tenancy-b"), name: "Tenancy B", signUp: true });
    // Place B on the dedicated tier, as scripts/make-dedicated.ts does: its data in
    // the dedicated database, its tenants row in the shared one.
    await loadDedicatedFixture(b.orgId);
    await sqlAs("owner", b.orgId, "INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')", [b.orgId]);
  });

  describe("routing", () => {
    it("B's tools read B's own database: its order is there, and nowhere in the shared one", async () => {
      const reply = await callTool(b.token, "list_orders", {});
      expect(reply.result.structuredContent.orders.map((o: { order_ref: string }) => o.order_ref)).toEqual(["E-1"]);
      const inShared = await sqlAs<{ n: number }>("superuser", null, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [b.orgId]);
      expect(inShared[0].n).toBe(0);
    });

    it("B's writes land in B's database only", async () => {
      const reply = await callTool(b.token, "create_order", { customer_email: "zara@enterprise.pk", lines: [{ product: "Saffron 10g", quantity: 1 }] });
      expect(reply.result.isError).toBeFalsy();
      const dedicated = await sqlAs<{ n: number }>("superuser", null, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [b.orgId], { database: "enterprise" });
      const shared = await sqlAs<{ n: number }>("superuser", null, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [b.orgId]);
      expect([dedicated[0].n, shared[0].n]).toEqual([2, 0]);
    });

    it("A's tools read the shared database and never B's", async () => {
      const reply = await callA("list_orders", { limit: 50 });
      expect(reply.result.structuredContent.matching).toEqual({ orders: 3, revenue: 530 });
      const inDedicated = await sqlAs<{ n: number }>("superuser", null, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [a.orgId], { database: "enterprise" });
      expect(inDedicated[0].n).toBe(0);
    });

    it("each company's placement is cached under its own KV key", async () => {
      expect(await env.TENANT_KV.get(`org:${a.orgId}:tenant`, "json")).toEqual({ tier: "shared", database: "HYPERDRIVE" });
      expect(await env.TENANT_KV.get(`org:${b.orgId}:tenant`, "json")).toEqual({ tier: "dedicated", database: "HYPERDRIVE_ENTERPRISE" });
    });

    it("a tenants row can't name a binding outside the pattern, or mix tier and binding", async () => {
      await expect(sqlAs("owner", a.orgId, "INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'dedicated', 'AUTH_DB')", [a.orgId], { rollback: true })).rejects.toThrow(/check constraint/);
      await expect(sqlAs("owner", a.orgId, "INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'shared', 'HYPERDRIVE_ENTERPRISE')", [a.orgId], { rollback: true })).rejects.toThrow(/check constraint/);
    });
  });

  describe("A tries to reach B", () => {
    it("guessed order refs and names: list_orders filters find nothing of B's", async () => {
      for (const filter of [{ customer: "zara" }, { customer: "zara@enterprise.pk" }, { product: "Saffron" }]) {
        const reply = await callA("list_orders", filter);
        expect(reply.result.structuredContent.matching.orders, JSON.stringify(filter)).toBe(0);
      }
    });

    it("create_order with B's customer looks exactly like an unknown customer", async () => {
      const viaB = await callA("create_order", { customer_email: "zara@enterprise.pk", lines: [{ product: "Tea", quantity: 1 }] });
      const unknown = await callA("create_order", { customer_email: "nobody-at-all@example.pk", lines: [{ product: "Tea", quantity: 1 }] });
      expect(viaB.result.isError).toBe(true);
      expect(viaB.result.content[0].text).toBe(unknown.result.content[0].text);
    });

    it("a query with its WHERE removed still sees only A's rows (RLS), in both databases", async () => {
      const shared = await sqlAs<{ org_id: string }>("connector", a.orgId, "SELECT DISTINCT org_id FROM orders");
      expect(shared.map((r) => r.org_id)).toEqual([a.orgId]);
      const dedicated = await sqlAs<{ n: number }>("connector", a.orgId, "SELECT count(*)::int AS n FROM orders", [], { database: "enterprise" });
      expect(dedicated[0].n).toBe(0);
      // And B, with no WHERE, sees only B in its own database and nothing in the shared one.
      const bOwn = await sqlAs<{ org_id: string }>("connector", b.orgId, "SELECT DISTINCT org_id FROM orders", [], { database: "enterprise" });
      expect(bOwn.map((r) => r.org_id)).toEqual([b.orgId]);
      const bShared = await sqlAs<{ n: number }>("connector", b.orgId, "SELECT count(*)::int AS n FROM orders");
      expect(bShared[0].n).toBe(0);
    });

    it("settings: A's change never reaches B, and each is cached under its own key", async () => {
      await callA("update_company_settings", { currency: "USD", sales_threshold: 5000 });
      const bSettings = await callTool(b.token, "get_company_settings", {});
      expect(bSettings.result.structuredContent).toMatchObject({ currency: "PKR", saved: false });
      const aCached = await env.TENANT_KV.get(`org:${a.orgId}:settings`, "json");
      const bCached = await env.TENANT_KV.get(`org:${b.orgId}:settings`, "json");
      expect(aCached).toMatchObject({ currency: "USD" });
      expect(bCached).toMatchObject({ currency: "PKR" });
      // B's settings live in B's database: A's version isn't in it.
      const inDedicated = await sqlAs<{ n: number }>("superuser", null, "SELECT count(*)::int AS n FROM company_settings WHERE org_id = $1", [a.orgId], { database: "enterprise" });
      expect(inDedicated[0].n).toBe(0);
    });

    it("every KV key in use starts with its own company", async () => {
      const { keys } = await env.TENANT_KV.list();
      expect(keys.length).toBeGreaterThan(0);
      for (const { name } of keys) expect(name).toMatch(/^org:[^:]+:(tenant|settings)$/);
    });

    it("the shared resources are the same for every company and hold no data; only the playbook differs", async () => {
      // Step 9 serves the MCP Apps widgets as ui:// resources. They are static
      // HTML: the data reaches a widget only through tool results, which run as
      // the caller. So A and B list the same URIs and read the same bytes.
      const listA = await rpc(a.token, "resources/list");
      const listB = await rpc(b.token, "resources/list");
      const uris = listA.result.resources.map((r: { uri: string }) => r.uri).sort();
      expect(uris).toEqual(listB.result.resources.map((r: { uri: string }) => r.uri).sort());
      // Step 10 adds the skills. The company-playbook has the same URI for both
      // companies but different content, built from the CALLER's company: it is
      // checked in test/skills.test.ts. Everything else must be identical bytes.
      const shared = uris.filter((u: string) => u !== "skill://stockroom/company-playbook/SKILL.md");
      expect(shared.length).toBe(uris.length - 1);
      for (const uri of shared) {
        expect(uri).toMatch(/^(ui|skill):\/\/stockroom\//);
        const readA = await rpc(a.token, "resources/read", { uri });
        const readB = await rpc(b.token, "resources/read", { uri });
        expect(readA.result.contents[0].text).toBe(readB.result.contents[0].text);
        for (const marker of B_MARKERS) expect(readA.result.contents[0].text).not.toContain(marker);
      }
      // A guessed URI with B's company in it is simply unknown.
      const guess = await mcpRequest(a.token, "resources/read", { uri: `ui://stockroom/${b.orgId}/orders.html` });
      expect(await guess.text()).toMatch(/error/i);
      // There are still no prompts.
      const prompts = await mcpRequest(a.token, "prompts/list", {});
      expect(prompts.status).toBe(404);
    });

    it("A can't switch its sign-in to B's company", async () => {
      const response = await browserA.fetch("/api/auth/organization/set-active", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId: b.orgId }),
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
    });

    it("A's token can't reach /mcp as B: the token's company is the only company", async () => {
      const response = await mcpRequest(a.token, "tools/call", { name: "list_orders", arguments: { org_id: b.orgId } });
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain("E-1");
    });

    it("nothing A saw contains any of B's customers, products, cities or order refs", () => {
      const all = seenByA.join("\n");
      expect(seenByA.length).toBeGreaterThan(5);
      expect(B_MARKERS.filter((m) => all.includes(m))).toEqual([]);
    });
  });
});
