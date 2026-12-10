import { beforeAll, describe, expect, it } from "vitest";
import { loadFixture, sqlAs } from "./db";
import { callTool, connect, rpc, uniqueEmail, type Connection } from "./helpers";

// These tests run the tools against a real Postgres database that this test run
// created and migrated (test/global-setup.ts), so a wrong SQL statement fails here.

// The migration checks look at the data itself, across companies, so they run as
// the superuser, which skips row-level security. Tools never connect this way.
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => sqlAs<T>("superuser", null, text, params);

describe("the migrations", () => {
  it("normalize the demo spreadsheet without losing or inventing sales", async () => {
    // Worked out another way: split the flat sheet's cells by hand in SQL and add them up.
    const [flat] = await sql<{ total: string }>(
      `SELECT sum(p::numeric * q::numeric) AS total FROM staging.flat_sales f,
         unnest(string_to_array(f.unit_price, ';'), string_to_array(f.quantity, ';')) AS x(p, q) WHERE f.org_id = 'demo'`,
    );
    const [normalized] = await sql<{ total: string }>(`SELECT sum(quantity * unit_price) AS total FROM order_items WHERE org_id = 'demo'`);
    expect(Number(normalized.total)).toBe(Number(flat.total));

    const [orders] = await sql<{ flat: number; normalized: number }>(
      `SELECT (SELECT count(DISTINCT order_ref)::int FROM staging.flat_sales WHERE org_id = 'demo') AS flat,
              (SELECT count(*)::int FROM orders WHERE org_id = 'demo') AS normalized`,
    );
    expect(orders.normalized).toBe(orders.flat);
  });

  it("store each customer once, with the city from their latest order", async () => {
    const [cities] = await sql<{ n: number }>(`SELECT count(DISTINCT customer_city)::int AS n FROM staging.flat_sales WHERE customer_name = 'Hassan Stores'`);
    expect(cities.n).toBe(2); // the anomaly the sheet had
    const rows = await sql<{ city: string }>(`SELECT city FROM customers WHERE org_id = 'demo' AND name = 'Hassan Stores'`);
    expect(rows).toEqual([{ city: "Karachi" }]);
  });

  it("keep the sold price on each line, even after the list price rose", async () => {
    const [rice] = await sql<{ list: string; lowest: string }>(
      `SELECT p.list_price AS list, min(i.unit_price) AS lowest FROM products p
       JOIN order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
       WHERE p.org_id = 'demo' AND p.name = 'Basmati Rice 5kg' GROUP BY p.list_price`,
    );
    expect(Number(rice.list)).toBe(2690);
    expect(Number(rice.lowest)).toBe(2450);
  });

  it("refuse a row that points at another company's row", async () => {
    // Company keys are part of every foreign key, so this order line can't use demo's order.
    const [demoOrder] = await sql<{ order_id: number }>(`SELECT order_id FROM orders WHERE org_id = 'demo' LIMIT 1`);
    const [demoProduct] = await sql<{ product_id: number }>(`SELECT product_id FROM products WHERE org_id = 'demo' LIMIT 1`);
    await expect(
      sql(`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('other-company', $1, $2, 1, 1)`, [
        demoOrder.order_id,
        demoProduct.product_id,
      ]),
    ).rejects.toThrow(/foreign key/);
  });

  it("enforce the rules with constraints", async () => {
    await expect(sql(`INSERT INTO customers (org_id, name, email, city) VALUES ('demo', 'X', 'not-an-email', 'Y')`)).rejects.toThrow(/check/);
    await expect(sql(`INSERT INTO customers (org_id, name, email, city) VALUES ('demo', 'Again', 'orders@karachifoods.pk', 'Y')`)).rejects.toThrow(/unique|duplicate/);
  });
});

describe("customer questions keep customers apart by their ID, not their name", () => {
  let carol: Connection;

  beforeAll(async () => {
    carol = await connect({ email: uniqueEmail("carol"), name: "Carol", signUp: true });
    await loadFixture(carol.orgId);
    // A second customer also called Asim, even in the same city: names aren't unique, only emails are.
    const owner = (text: string) => sqlAs("owner", carol.orgId, text, [carol.orgId]);
    await owner(`INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Asim', 'asim.two@example.pk', 'Karachi')`);
    await owner(
      `INSERT INTO orders (org_id, order_ref, customer_id, order_date)
       SELECT $1, 'A-4', customer_id, '2026-03-01' FROM customers WHERE org_id = $1 AND email = 'asim.two@example.pk'`,
    );
    await owner(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, 1, 100 FROM orders o JOIN products p ON p.org_id = o.org_id AND p.name = 'Rice'
        WHERE o.org_id = $1 AND o.order_ref = 'A-4'`,
    );
  });

  const ask = async (question: string, range: { from?: string; to?: string } = {}) =>
    (await callTool(carol.token, "answer_business_question", { question, ...range })).result.structuredContent.rows;

  it("best_customers: two customers called Asim get their own totals", async () => {
    expect(await ask("best_customers")).toEqual([
      { customer: "Asim", city: "Karachi", orders: 2, revenue: 330 },
      { customer: "Bina", city: "Lahore", orders: 1, revenue: 200 },
      { customer: "Asim", city: "Karachi", orders: 1, revenue: 100 },
    ]);
  });

  it("orders_per_customer: each Asim keeps their own count and last order", async () => {
    expect(await ask("orders_per_customer")).toEqual([
      { customer: "Asim", orders: 2, last_order: "2026-02-05" },
      { customer: "Asim", orders: 1, last_order: "2026-03-01" },
      { customer: "Bina", orders: 1, last_order: "2026-02-20" },
    ]);
  });

  it("get_sales_summary by customer: two groups called Asim, and the group count counts customers", async () => {
    const reply = await callTool(carol.token, "get_sales_summary", { group_by: "customer" });
    const summary = reply.result.structuredContent;
    expect(summary.rows.map((r: { group: string; orders: number; revenue: number }) => [r.group, r.orders, r.revenue])).toEqual([
      ["Asim", 2, 330],
      ["Bina", 1, 200],
      ["Asim", 1, 100],
    ]);
    expect(summary.groups).toBe(3);
  });

  it("inactive_customers: the Asim who stopped ordering is not hidden by the one who still orders", async () => {
    expect(await ask("inactive_customers", { to: "2026-04-01" })).toEqual([
      { customer: "Asim", city: "Karachi", last_order: "2026-02-05", days_since_last_order: 55 },
      { customer: "Bina", city: "Lahore", last_order: "2026-02-20", days_since_last_order: 40 },
      { customer: "Asim", city: "Karachi", last_order: "2026-03-01", days_since_last_order: 31 },
    ]);
  });
});

describe("the sales tools", () => {
  let ali: Connection;
  let bilal: Connection;

  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("ali"), name: "Ali", signUp: true });
    bilal = await connect({ email: uniqueEmail("bilal"), name: "Bilal", signUp: true });
    await loadFixture(ali.orgId);
  });

  it("lists the tools, read-only except the ones that write", async () => {
    const reply = await rpc(ali.token, "tools/list");
    const tools = reply.result.tools as { name: string; annotations: { readOnlyHint?: boolean; destructiveHint?: boolean } }[];
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document", "add_to_draft", "answer_business_question", "approve_report", "bulk_import_orders", "cancel_sales_report", "clear_draft", "compare_designs", "confirm_report_size", "create_order", "describe_schema", "find_products", "generate_sales_report",
      "get_company_playbook", "get_company_settings", "get_import_status", "get_my_plan", "get_report_status", "get_sales_summary", "invite_member", "list_audit_log", "list_company_members", "list_my_companies", "list_orders", "list_recent_events",
      "open_order_form", "remove_member", "search_sales_policy", "show_sales_dashboard", "start_sales_report", "submit_draft", "update_company_playbook", "update_company_settings", "upgrade_plan", "view_draft",
    ]);
    // Writes: create_order adds (not destructive); settings and removal replace or delete (destructive).
    // add_policy_document replaces what searches answer, so it is destructive too.
    const writes: Record<string, boolean> = { create_order: false, invite_member: false, update_company_settings: true, remove_member: true, add_policy_document: true, update_company_playbook: true, add_to_draft: false, clear_draft: true, submit_draft: false, bulk_import_orders: false, start_sales_report: false, approve_report: false, generate_sales_report: false, confirm_report_size: false, cancel_sales_report: true, upgrade_plan: false };
    for (const t of tools) expect(t.annotations.readOnlyHint, t.name).toBe(!(t.name in writes));
    for (const [name, destructive] of Object.entries(writes)) expect(tools.find((t) => t.name === name)!.annotations.destructiveHint, name).toBe(destructive);
  });

  it("every tool is ready for the directories: a title in its annotations, every hint set, a short snake_case name", async () => {
    const tools = (await rpc(ali.token, "tools/list")).result.tools as { name: string; title?: string; annotations: Record<string, unknown> }[];
    for (const t of tools) {
      expect(t.name, t.name).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
      expect(t.annotations.title, t.name).toBe(t.title);
      expect(typeof t.annotations.readOnlyHint, t.name).toBe("boolean");
      expect(typeof t.annotations.openWorldHint, t.name).toBe("boolean");
      if (t.annotations.readOnlyHint === false) expect(typeof t.annotations.destructiveHint, t.name).toBe("boolean");
    }
  });

  it("describe_schema shows keys with the company in them, and this company's row counts", async () => {
    const reply = await callTool(ali.token, "describe_schema", {});
    const tables = reply.result.structuredContent.tables as { name: string; rows: number; primaryKey: string[]; foreignKeys: { columns: string[]; references: string }[] }[];
    const items = tables.find((t) => t.name === "order_items")!;
    expect(items.primaryKey).toEqual(["org_id", "order_id", "product_id"]);
    expect(items.foreignKeys.map((f) => f.references).sort()).toEqual(["orders(org_id, order_id)", "products(org_id, product_id)"]);
    expect(tables.find((t) => t.name === "orders")!.rows).toBe(3);
  });

  it("monthly_revenue matches the totals worked out by hand", async () => {
    const reply = await callTool(ali.token, "answer_business_question", { question: "monthly_revenue" });
    expect(reply.result.structuredContent.rows).toEqual([
      { month: "2026-01", orders: 1, revenue: 230 },
      { month: "2026-02", orders: 2, revenue: 300 },
    ]);
  });

  it("best_customers and a date range give the hand-worked answers", async () => {
    const best = await callTool(ali.token, "answer_business_question", { question: "best_customers" });
    expect(best.result.structuredContent.rows).toEqual([
      { customer: "Asim", city: "Karachi", orders: 2, revenue: 330 },
      { customer: "Bina", city: "Lahore", orders: 1, revenue: 200 },
    ]);
    // February only: 'to' is the day after the last day.
    const feb = await callTool(ali.token, "answer_business_question", { question: "best_customers", from: "2026-02-01", to: "2026-03-01" });
    expect(feb.result.structuredContent.rows.map((r: { revenue: number }) => r.revenue)).toEqual([200, 100]);
  });

  it("sold_below_list_price finds the line sold before the price rise", async () => {
    const reply = await callTool(ali.token, "answer_business_question", { question: "sold_below_list_price" });
    expect(reply.result.structuredContent.rows).toEqual([{ product: "Rice", list_price: 100, lowest_sold_price: 90, units_sold_below_list: 2 }]);
  });

  it("answers every one of the ten questions", async () => {
    const questions = [
      "monthly_revenue", "top_products", "best_customers", "revenue_by_category", "revenue_by_city",
      "average_order_value", "orders_per_customer", "sold_below_list_price", "slow_moving_products", "inactive_customers",
    ];
    for (const question of questions) {
      const reply = await callTool(ali.token, "answer_business_question", { question });
      expect(reply.result.isError, question).toBeFalsy();
      expect(reply.result.structuredContent.rows.length, question).toBeGreaterThan(0);
    }
  });

  it("refuses an unknown question and a backwards date range", async () => {
    const unknown = await callTool(ali.token, "answer_business_question", { question: "DROP TABLE orders" });
    expect(unknown.result?.isError ?? unknown.error).toBeTruthy();
    const backwards = await callTool(ali.token, "answer_business_question", { question: "monthly_revenue", from: "2026-03-01", to: "2026-01-01" });
    expect(backwards.result.isError).toBe(true);
  });

  it("compare_designs shows the two-cities anomaly and the wrong flat total", async () => {
    const cities = await callTool(ali.token, "compare_designs", { comparison: "customer_cities" });
    expect(cities.result.structuredContent.anomalies.join(" ")).toContain("Asim in 2 cities (Hyderabad, Karachi)");
    expect(cities.result.structuredContent.normalized).toContainEqual({ customer: "Asim", city: "Karachi" });

    const revenue = await callTool(ali.token, "compare_designs", { comparison: "revenue_by_customer" });
    expect(revenue.result.structuredContent.flat).toContainEqual({ customer: "Asim", revenue: 100, rows_skipped: 1 });
    expect(revenue.result.structuredContent.normalized).toContainEqual({ customer: "Asim", revenue: 330 });
  });

  it("shows another company none of this company's sales", async () => {
    const schema = await callTool(bilal.token, "describe_schema", {});
    for (const table of schema.result.structuredContent.tables) expect(table.rows, table.name).toBe(0);

    const best = await callTool(bilal.token, "answer_business_question", { question: "best_customers" });
    expect(best.result.structuredContent.rows).toEqual([]);

    const cities = await callTool(bilal.token, "compare_designs", { comparison: "customer_cities" });
    expect(cities.result.structuredContent.flat).toEqual([]);
    expect(cities.result.structuredContent.normalized).toEqual([]);
  });
});
