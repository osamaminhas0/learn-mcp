import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadFixture, sqlAs } from "../db";
import { Browser, callTool, connect, mcpRequest, rpc, uniqueEmail, type Connection } from "../helpers";

// The cross-tenant suite (book lessons 18.13 and 19.12): two companies on the
// shared tier, and every way across the line we can think of. Every attempt must
// FAIL, so each test passes only when the other company stays out of reach.
//
//   A: Stockroom's sample shop, with the test fixture (rice, tea, oil, ...)
//   B: another shop, with data unlike anything in A's, so any leak is easy to spot

/** B's data. */
async function loadOtherFixture(orgId: string) {
  const owner = (text: string) => sqlAs("owner", orgId, text, [orgId]);
  await owner(`INSERT INTO products (org_id, sku, name, unit, reorder_point, reorder_qty, unit_cost) VALUES ($1, 'SAFF-10G', 'Saffron 10 g', 'tin', 2, 5, 900)`);
  await owner(`INSERT INTO suppliers (org_id, name, email, lead_time_days) VALUES ($1, 'Zara Spice Traders', 'zara@spice-traders.example', 7)`);
  await owner(
    `INSERT INTO purchase_orders (org_id, ref, supplier_id, created_by, note)
     SELECT $1, 'PO-20261210-ZARA01', id, 'fixture', 'Islamabad warehouse only' FROM suppliers WHERE org_id = $1`,
  );
  await owner(
    `INSERT INTO purchase_order_events (org_id, po_id, status, actor)
     SELECT $1, id, 'pending_approval', 'fixture' FROM purchase_orders WHERE org_id = $1`,
  );
  await owner(
    `INSERT INTO stock_movements (org_id, product_id, quantity, kind, reason, created_by)
     SELECT $1, id, 4, 'count', 'opening count', 'fixture' FROM products WHERE org_id = $1`,
  );
}

const B_MARKERS = ["Zara Spice Traders", "zara@spice-traders.example", "Saffron 10 g", "SAFF-10G", "PO-20261210-ZARA01", "Islamabad"];

/** Every company table, checked with no WHERE clause at all. */
const COMPANY_TABLES = [
  "products",
  "suppliers",
  "supplier_prices",
  "purchase_orders",
  "purchase_order_lines",
  "purchase_order_events",
  "stock_movements",
  "supplier_outbox",
  "po_reminders",
  "imports",
  "import_rows",
  "supplier_documents",
  "supplier_passages",
  "company_settings",
  "audit_log",
  "stock_on_hand",
  "purchase_order_status",
];

describe("cross-tenant: two companies on the shared tier", () => {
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
  /** A call whose arguments name B's things: its error echoes what A typed, so it is not
   *  added to seenByA, and each test checks the reply itself. */
  const probeA = (name: string, args: Record<string, unknown>) => callTool(a.token, name, args);

  beforeAll(async () => {
    browserA = new Browser();
    a = await connect({ email: uniqueEmail("tenancy-a"), name: "Tenancy A", signUp: true, browser: browserA });
    await loadFixture(a.orgId);
    b = await connect({ email: uniqueEmail("tenancy-b"), name: "Tenancy B", signUp: true });
    await loadOtherFixture(b.orgId);
  });

  describe("row-level security", () => {
    it("a query with its WHERE removed sees only the caller's rows, in every company table and view", async () => {
      for (const table of COMPANY_TABLES) {
        const asA = await sqlAs<{ org_id: string }>("connector", a.orgId, `SELECT DISTINCT org_id FROM ${table}`);
        expect(asA.every((r) => r.org_id === a.orgId), table).toBe(true);
        const asB = await sqlAs<{ org_id: string }>("connector", b.orgId, `SELECT DISTINCT org_id FROM ${table}`);
        expect(asB.every((r) => r.org_id === b.orgId), table).toBe(true);
      }
      // A's fixture really is there, so "nothing of B's" isn't just "nothing at all".
      const products = await sqlAs<{ n: number }>("connector", a.orgId, "SELECT count(*)::int AS n FROM products");
      expect(products[0].n).toBe(3);
    });

    it("with no company set, the connector sees nothing at all", async () => {
      for (const table of COMPANY_TABLES) {
        const rows = await sqlAs<{ n: number }>("connector", null, `SELECT count(*)::int AS n FROM ${table}`);
        expect(rows[0].n, table).toBe(0);
      }
    });

    it("A can't write a row for B, even by naming B's company", async () => {
      await expect(
        sqlAs("connector", a.orgId, "INSERT INTO suppliers (org_id, name, email, lead_time_days) VALUES ($1, 'x', 'x@x.example', 1)", [b.orgId], { rollback: true }),
      ).rejects.toThrow(/row-level security/);
    });

    it("A can't point a row at B's product: every foreign key includes the company", async () => {
      const [bProduct] = await sqlAs<{ id: string }>("owner", b.orgId, "SELECT id FROM products WHERE org_id = $1", [b.orgId]);
      await expect(
        sqlAs(
          "connector",
          a.orgId,
          "INSERT INTO stock_movements (org_id, product_id, quantity, kind, created_by) VALUES ($1, $2, 1, 'adjustment', 'test')",
          [a.orgId, bProduct.id],
          { rollback: true },
        ),
      ).rejects.toThrow(/foreign key/);
    });
  });

  describe("A tries to reach B through the tools", () => {
    it("settings: A's change never reaches B, and each is cached under its own key", async () => {
      const changed = await callA("update_company_settings", { currency: "USD", reminder_after_days: 5 });
      // The confirmation fallback (two calls) when the test client has no elicitation.
      const token = changed.result.structuredContent?.confirmation_token;
      if (token) await callA("update_company_settings", { currency: "USD", reminder_after_days: 5, confirmation_token: token });
      const aSettings = await callA("get_company_settings", {});
      expect(aSettings.result.structuredContent).toMatchObject({ currency: "USD", reminder_after_days: 5, saved: true });
      const bSettings = await callTool(b.token, "get_company_settings", {});
      expect(bSettings.result.structuredContent).toMatchObject({ currency: "PKR", saved: false });
      expect(await env.TENANT_KV.get(`org:${a.orgId}:settings`, "json")).toMatchObject({ currency: "USD" });
      expect(await env.TENANT_KV.get(`org:${b.orgId}:settings`, "json")).toMatchObject({ currency: "PKR" });
    });

    it("the audit log shows each company only its own calls", async () => {
      await callTool(b.token, "list_my_companies", {});
      const log = await callA("list_audit_log", { limit: 50 });
      const who = new Set(log.result.structuredContent.entries.map((e: { who: string }) => e.who));
      expect(who.size).toBeGreaterThan(0);
      const bLog = await callTool(b.token, "list_audit_log", { limit: 50 });
      for (const entry of bLog.result.structuredContent.entries) expect(who.has(entry.who)).toBe(false);
    });

    it("members: A's list holds only A's people", async () => {
      const members = await callA("list_company_members", {});
      expect(members.result.structuredContent.members.map((m: { email: string }) => m.email)).toEqual([a.email]);
    });

    it("remove_member with B's email looks exactly like an unknown email", async () => {
      const first = async (email: string) => {
        const reply = await callA("remove_member", { email });
        const token = reply.result.structuredContent?.confirmation_token;
        return token ? callA("remove_member", { email, confirmation_token: token }) : reply;
      };
      const viaB = await first(b.email);
      const unknown = await first("nobody-at-all@example.pk");
      expect(viaB.result.isError).toBe(true);
      expect(viaB.result.content[0].text.replace(b.email, "<email>")).toBe(unknown.result.content[0].text.replace("nobody-at-all@example.pk", "<email>"));
      // B is still a member of B's company.
      expect((await callTool(b.token, "list_my_companies", {})).result.isError).toBeFalsy();
    });

    it("every KV key in use starts with its own company", async () => {
      const { keys } = await env.TENANT_KV.list();
      expect(keys.length).toBeGreaterThan(0);
      for (const { name } of keys) expect(name).toMatch(/^org:[^:]+:settings$/);
    });

    it("the shared resources are the same for every company and hold no data", async () => {
      const listA = await rpc(a.token, "resources/list");
      const listB = await rpc(b.token, "resources/list");
      const uris = listA.result.resources.map((r: { uri: string }) => r.uri).sort();
      expect(uris).toEqual(listB.result.resources.map((r: { uri: string }) => r.uri).sort());
      for (const uri of uris) {
        expect(uri).toMatch(/^ui:\/\/stockroom-inventory\//);
        const readA = await rpc(a.token, "resources/read", { uri });
        const readB = await rpc(b.token, "resources/read", { uri });
        expect(readA.result.contents[0].text).toBe(readB.result.contents[0].text);
        for (const marker of B_MARKERS) expect(readA.result.contents[0].text).not.toContain(marker);
      }
      // There are no prompts.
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

    it("A's token can't reach /mcp as B: a company argument is ignored", async () => {
      const response = await mcpRequest(a.token, "tools/call", { name: "list_company_members", arguments: { org_id: b.orgId } });
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain(b.email);
    });

    it("stock and suppliers: A sees only its own, and can't move B's product", async () => {
      const stock = await callA("show_stock", { search: "SAFF" });
      expect(stock.result.structuredContent.products).toEqual([]);
      expect((await callA("show_stock", {})).result.structuredContent.products.map((p: { sku: string }) => p.sku).sort()).toEqual(["OIL-1L", "RICE-5KG", "TEA-500"]);
      expect((await callA("list_suppliers", {})).result.structuredContent.suppliers).toHaveLength(2);
      const moved = await probeA("record_stock_movement", { sku: "SAFF-10G", kind: "adjustment", quantity: -4, reason: "cross-tenant probe" });
      expect(moved.result.isError).toBe(true);
      expect(moved.result.content[0].text).toMatch(/no product with SKU/);
      const left = await sqlAs<{ on_hand: number }>("owner", b.orgId, "SELECT on_hand FROM stock_on_hand WHERE org_id = $1", [b.orgId]);
      expect(left[0].on_hand).toBe(4);
    });

    it("purchase orders: B's PO looks exactly like one that doesn't exist, for every PO tool", async () => {
      const unknown = await probeA("get_purchase_order", { ref: "PO-20261210-NOPE99" });
      for (const [tool, args] of [
        ["get_purchase_order", { ref: "PO-20261210-ZARA01" }],
        ["approve_purchase_order", { ref: "PO-20261210-ZARA01" }],
        ["cancel_purchase_order", { ref: "PO-20261210-ZARA01" }],
        ["confirm_delivery", { ref: "PO-20261210-ZARA01" }],
      ] as const) {
        const reply = await probeA(tool, args);
        expect(reply.result.isError, tool).toBe(true);
        expect(reply.result.content[0].text.replace("ZARA01", "NOPE99"), tool).toBe(unknown.result.content[0].text);
      }
      expect((await callA("list_purchase_orders", {})).result.structuredContent.orders).toEqual([]);
      // B's PO is still only pending: nothing A did reached it.
      const events = await sqlAs<{ status: string }>("owner", b.orgId, "SELECT status FROM purchase_order_events WHERE org_id = $1", [b.orgId]);
      expect(events.map((e) => e.status)).toEqual(["pending_approval"]);
    });

    it("A can't order from B's supplier or B's product", async () => {
      const supplier = await probeA("create_purchase_order", { supplier: "zara@spice-traders.example", lines: [{ sku: "RICE-5KG", quantity: 1 }] });
      expect(supplier.result.content[0].text).toMatch(/no supplier/);
      const product = await probeA("create_purchase_order", { supplier: "Karachi Grains", lines: [{ sku: "SAFF-10G", quantity: 1 }] });
      expect(product.result.content[0].text).toMatch(/no product with SKU/);
    });

    it("imports: A can't import a price list for B's supplier, and a count of B's SKU changes nothing of B's", async () => {
      const prices = await probeA("import_csv", { kind: "price_list", supplier: "zara@spice-traders.example", csv: "sku,unit_price\nRICE-5KG,1" });
      expect(prices.result.content[0].text).toMatch(/no supplier/);
      const started = await probeA("import_csv", { kind: "stock_count", csv: "sku,counted\nSAFF-10G,0" });
      const importId = started.result.structuredContent.import_id;
      await vi.waitFor(async () => expect((await probeA("get_import_status", { import_id: importId })).result.structuredContent.state).toBe("finished"), {
        timeout: 50_000,
        interval: 500,
      });
      const left = await sqlAs<{ on_hand: number }>("owner", b.orgId, "SELECT on_hand FROM stock_on_hand WHERE org_id = $1", [b.orgId]);
      expect(left[0].on_hand).toBe(4);
    }, 60_000);

    it("nothing A saw contains any of B's products, suppliers, cities or PO refs", () => {
      const all = seenByA.join("\n");
      expect(seenByA.length).toBeGreaterThan(5);
      expect(B_MARKERS.filter((m) => all.includes(m))).toEqual([]);
    });
  });
});
