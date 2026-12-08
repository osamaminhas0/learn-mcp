import { beforeAll, describe, expect, it } from "vitest";
import { loadFixture, sqlAs } from "./db";
import { callTool, connect, uniqueEmail, type Connection } from "./helpers";

// list_orders, get_sales_summary and create_order against the hand-checkable
// fixture in test/db.ts (orders A-1 230, A-2 100, A-3 200; total 530).

type OrderRow = { order_ref: string; total: number };

describe("list_orders", () => {
  let ali: Connection;
  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("ali"), name: "Ali", signUp: true });
    await loadFixture(ali.orgId);
  });

  it("pages through every order, newest first, with a cursor and no repeats", async () => {
    const first = await callTool(ali.token, "list_orders", { limit: 2 });
    const page1 = first.result.structuredContent;
    expect(page1.orders.map((o: OrderRow) => o.order_ref)).toEqual(["A-3", "A-2"]);
    expect(page1.matching).toEqual({ orders: 3, revenue: 530 });
    expect(page1.nextCursor).toBeTypeOf("string");

    const second = await callTool(ali.token, "list_orders", { limit: 2, cursor: page1.nextCursor });
    const page2 = second.result.structuredContent;
    expect(page2.orders.map((o: OrderRow) => o.order_ref)).toEqual(["A-1"]);
    expect(page2.orders[0]).toMatchObject({ customer: "Asim", city: "Karachi", lines: 2, units: 3, total: 230 });
    expect(page2.nextCursor).toBeNull();
  });

  it("filters by customer, product and date, and the summary follows the filters", async () => {
    const bina = await callTool(ali.token, "list_orders", { customer: "BINA" });
    expect(bina.result.structuredContent.orders.map((o: OrderRow) => o.order_ref)).toEqual(["A-3"]);

    const rice = await callTool(ali.token, "list_orders", { product: "ric" });
    expect(rice.result.structuredContent.matching).toEqual({ orders: 2, revenue: 330 });

    const feb = await callTool(ali.token, "list_orders", { from: "2026-02-01", to: "2026-03-01" });
    expect(feb.result.structuredContent.orders.map((o: OrderRow) => o.order_ref)).toEqual(["A-3", "A-2"]);
  });

  it("treats % and _ in a filter as plain characters, not wildcards", async () => {
    const reply = await callTool(ali.token, "list_orders", { customer: "%" });
    expect(reply.result.structuredContent.orders).toEqual([]);
  });

  it("refuses a cursor it didn't make, with a way to recover", async () => {
    const reply = await callTool(ali.token, "list_orders", { cursor: "not-a-cursor" });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("without a cursor");
  });
});

describe("get_sales_summary", () => {
  let ali: Connection;
  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("ali"), name: "Ali", signUp: true });
    await loadFixture(ali.orgId);
  });

  it("totals by month in date order, with a grand total", async () => {
    const reply = await callTool(ali.token, "get_sales_summary", { group_by: "month" });
    expect(reply.result.structuredContent).toMatchObject({
      rows: [
        { group: "2026-01", orders: 1, units: 3, revenue: 230 },
        { group: "2026-02", orders: 2, units: 5, revenue: 300 },
      ],
      groups: 2,
      total: { orders: 3, units: 8, revenue: 530 },
    });
  });

  it("totals by product and customer, biggest first, and says when groups are cut off", async () => {
    const products = await callTool(ali.token, "get_sales_summary", { group_by: "product" });
    expect(products.result.structuredContent.rows.map((r: { group: string; revenue: number }) => [r.group, r.revenue])).toEqual([
      ["Rice", 280],
      ["Tea", 250],
    ]);
    const top = await callTool(ali.token, "get_sales_summary", { group_by: "customer", limit: 1 });
    expect(top.result.structuredContent.rows).toEqual([{ group: "Asim", orders: 2, units: 4, revenue: 330 }]);
    expect(top.result.structuredContent.groups).toBe(2);
    expect(top.result.content[0].text).toContain("Showing 1 of 2 groups");
  });
});

describe("create_order", () => {
  let ali: Connection;
  const orderCount = async (orgId: string) =>
    (await sqlAs<{ n: number }>("owner", orgId, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]))[0].n;

  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("ali"), name: "Ali", signUp: true });
    await loadFixture(ali.orgId);
  });

  it("saves the order and its lines, at the current list price", async () => {
    const reply = await callTool(ali.token, "create_order", {
      customer_email: "Asim@Example.pk",
      order_date: "2026-03-01",
      lines: [
        { product: "rice", quantity: 3 },
        { product: "Tea", quantity: 2 },
      ],
    });
    const order = reply.result.structuredContent;
    expect(reply.result.isError).toBeFalsy();
    expect(order.order_ref).toMatch(/^SO-20260301-[A-Z2-9]{6}$/);
    expect(order).toMatchObject({
      customer: "Asim",
      total: 400, // 3 x 100 + 2 x 50, list prices, not the 90 Rice once sold at
      lines: [
        { product: "Rice", quantity: 3, unit_price: 100, line_total: 300 },
        { product: "Tea", quantity: 2, unit_price: 50, line_total: 100 },
      ],
    });
    // It is really there, and list_orders shows it first.
    const list = await callTool(ali.token, "list_orders", { limit: 1 });
    expect(list.result.structuredContent.orders[0]).toMatchObject({ order_ref: order.order_ref, total: 400 });
  });

  it("saves nothing when one line is wrong, and names the bad product", async () => {
    const before = await orderCount(ali.orgId);
    const reply = await callTool(ali.token, "create_order", {
      customer_email: "bina@example.pk",
      lines: [
        { product: "Tea", quantity: 1 },
        { product: "Coffee", quantity: 1 },
      ],
    });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain('"Coffee"');
    expect(await orderCount(ali.orgId)).toBe(before);
  });

  it("rolls back the header when a line fails inside the database", async () => {
    // Make the second INSERT (the lines) fail after the header INSERT succeeded:
    // a CHECK on order_items the tool can't know about. Done and undone as the
    // owner, in this test only.
    const before = await orderCount(ali.orgId);
    await sqlAs("owner", null, "ALTER TABLE order_items ADD CONSTRAINT test_no_big_lines CHECK (quantity < 500) NOT VALID");
    try {
      const reply = await callTool(ali.token, "create_order", { customer_email: "bina@example.pk", lines: [{ product: "Tea", quantity: 900 }] });
      expect(reply.result.isError).toBe(true);
      expect(await orderCount(ali.orgId)).toBe(before); // no header left behind
    } finally {
      await sqlAs("owner", null, "ALTER TABLE order_items DROP CONSTRAINT test_no_big_lines");
    }
  });

  it("refuses bad input with messages the model can act on", async () => {
    const twice = await callTool(ali.token, "create_order", {
      customer_email: "asim@example.pk",
      lines: [{ product: "Tea", quantity: 1 }, { product: "tea", quantity: 2 }],
    });
    expect(twice.result.content[0].text).toContain("combine its quantities");

    const future = await callTool(ali.token, "create_order", { customer_email: "asim@example.pk", order_date: "2999-01-01", lines: [{ product: "Tea", quantity: 1 }] });
    expect(future.result.content[0].text).toContain("in the future");

    const tooMany = await callTool(ali.token, "create_order", { customer_email: "asim@example.pk", lines: [{ product: "Tea", quantity: 5000 }] });
    expect(tooMany.result?.isError ?? tooMany.error).toBeTruthy();

    const noLines = await callTool(ali.token, "create_order", { customer_email: "asim@example.pk", lines: [] });
    expect(noLines.result?.isError ?? noLines.error).toBeTruthy();
  });
});
