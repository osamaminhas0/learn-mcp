import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { ToolProblem } from "../src/db";
import { createOrder, listOrders, salesSummary } from "../src/orders";
import { answerQuestion, compareDesigns, COMPARISONS, describeSchema, QUESTIONS } from "../src/sales";
import { loadFixture, sqlAs, withClient } from "./db";

// The query check: the one bug the data matrix CAN'T see.
//
// If a tool's query forgets `org_id = $1`, row-level security still hides the
// other company's rows, so every matrix test passes and the bug ships. It stays
// harmless only until the day the policy is wrong, or a query runs as a role that
// skips it. So here every query function runs as the SUPERUSER, which skips
// row-level security entirely: the query's own WHERE clause is the only thing
// left between company A and company B, and it must be enough on its own.

const A = "query-check-company";
const B = "demo";

/** Runs `work` as the superuser in a transaction that is always rolled back. */
const asSuperuser = <T>(work: (db: Client) => Promise<T>) =>
  withClient("superuser", async (db) => {
    await db.query("BEGIN");
    try {
      return await work(db);
    } finally {
      await db.query("ROLLBACK");
    }
  });

describe("query check: every tool query, with row-level security switched off", () => {
  let markers: string[];
  const seen: string[] = [];

  beforeAll(async () => {
    await loadFixture(A);
    const rows = await sqlAs<{ m: string }>(
      "superuser",
      null,
      `SELECT name AS m FROM customers WHERE org_id = $1 UNION SELECT email FROM customers WHERE org_id = $1
       UNION SELECT name FROM products WHERE org_id = $1 UNION SELECT order_ref FROM orders WHERE org_id = $1`,
      [B],
    );
    markers = rows.map((r) => r.m);
  });

  it("is really running without row-level security", async () => {
    const [all] = await sqlAs<{ companies: number }>("superuser", null, "SELECT count(DISTINCT org_id)::int AS companies FROM orders");
    expect(all.companies).toBeGreaterThanOrEqual(2);
  });

  it("describe_schema counts only A's rows", async () => {
    const tables = await asSuperuser((db) => describeSchema(db, A));
    expect(Object.fromEntries(tables.map((t) => [t.name, t.rows]))).toEqual({ customers: 2, categories: 2, products: 2, orders: 3, order_items: 4 });
  });

  it("every business question sees only A's rows", async () => {
    for (const question of QUESTIONS) {
      const rows = await asSuperuser((db) => answerQuestion(db, A, question, {}, 25));
      expect(rows.length, question).toBeGreaterThan(0);
      seen.push(JSON.stringify(rows));
    }
  });

  it("every comparison sees only A's rows", async () => {
    for (const comparison of COMPARISONS) seen.push(JSON.stringify(await asSuperuser((db) => compareDesigns(db, A, comparison))));
  });

  it("list_orders and its summary see only A's orders", async () => {
    const page = await asSuperuser((db) => listOrders(db, A, {}, null, 50));
    expect(page.matching).toEqual({ orders: 3, revenue: 530 });
    expect(page.orders.map((o) => o.order_ref).sort()).toEqual(["A-1", "A-2", "A-3"]);
    seen.push(JSON.stringify(page));
  });

  it("get_sales_summary totals only A's sales", async () => {
    for (const group of ["month", "product", "customer"] as const) {
      const summary = await asSuperuser((db) => salesSummary(db, A, group, {}, 25));
      expect(summary.total.revenue, group).toBe(530);
      seen.push(JSON.stringify(summary));
    }
  });

  it("create_order can't find B's customer or product", async () => {
    const [bCustomer] = await sqlAs<{ email: string }>("superuser", null, "SELECT email FROM customers WHERE org_id = $1 LIMIT 1", [B]);
    const [bProduct] = await sqlAs<{ name: string }>("superuser", null, "SELECT name FROM products WHERE org_id = $1 LIMIT 1", [B]);
    await expect(
      asSuperuser((db) => createOrder(db, A, { customerEmail: bCustomer.email, orderDate: "2026-03-01", lines: [{ product: "Tea", quantity: 1 }] }, "test")),
    ).rejects.toBeInstanceOf(ToolProblem);
    await expect(
      asSuperuser((db) => createOrder(db, A, { customerEmail: "asim@example.pk", orderDate: "2026-03-01", lines: [{ product: bProduct.name, quantity: 1 }] }, "test")),
    ).rejects.toThrow(/No product named/);
  });

  it("no query returned any of B's customers, emails, products or order refs", () => {
    const all = seen.join("\n");
    expect(markers.filter((m) => all.includes(m))).toEqual([]);
  });
});
