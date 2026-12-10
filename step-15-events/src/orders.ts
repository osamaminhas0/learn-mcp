import type { Client } from "pg";
import { ToolProblem } from "./db";
import { recordOrderEvents } from "./events";

// The queries behind list_orders, get_sales_summary and create_order. Like
// sales.ts, every statement is fixed SQL with parameters, and $1 is always the
// caller's company. Each query ALSO filters on org_id even though row-level
// security already does: the policy is the second guard, not the only one, and
// test/query-check.test.ts runs these queries with the policies switched off.

const LINE_TOTAL = `i.quantity * i.unit_price`;

/** Makes user text safe inside LIKE: % and _ are wildcards, \ is the escape. */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// ---------------------------------------------------------------------------
// list_orders: filters plus keyset (cursor) pagination
// ---------------------------------------------------------------------------

export interface OrderFilters {
  from?: string;
  to?: string;
  /** Part of the customer's name or email. */
  customer?: string;
  /** Part of a product name; an order matches if any of its lines does. */
  product?: string;
}

/** Where the next page starts: the last order of this page, newest first. */
export interface Cursor {
  date: string;
  id: number;
}

export interface OrderRow {
  order_ref: string;
  order_date: string;
  customer: string;
  city: string;
  lines: number;
  units: number;
  total: number;
}

// The filters every list query shares. $1 company, $2 from, $3 to (exclusive),
// $4 customer pattern, $5 product pattern. NULL means "no filter".
const ORDER_FILTER = `
  o.org_id = $1
  AND ($2::date IS NULL OR o.order_date >= $2::date)
  AND ($3::date IS NULL OR o.order_date < $3::date)
  AND ($4::text IS NULL OR cu.name ILIKE $4 OR cu.email ILIKE $4)
  AND ($5::text IS NULL OR EXISTS (
        SELECT 1 FROM order_items fi JOIN products fp ON fp.org_id = fi.org_id AND fp.product_id = fi.product_id
         WHERE fi.org_id = o.org_id AND fi.order_id = o.order_id AND fp.name ILIKE $5))`;

const filterParams = (orgId: string, f: OrderFilters) => [
  orgId,
  f.from ?? null,
  f.to ?? null,
  f.customer ? likePattern(f.customer) : null,
  f.product ? likePattern(f.product) : null,
];

/**
 * One page of orders, newest first. Keyset pagination: the next page starts
 * strictly after (date, id) of the last row, so it stays correct while new
 * orders arrive, and Postgres never counts past skipped rows the way OFFSET does.
 */
export async function listOrders(
  db: Client,
  orgId: string,
  filters: OrderFilters,
  cursor: Cursor | null,
  limit: number,
): Promise<{ orders: OrderRow[]; next: Cursor | null; matching: { orders: number; revenue: number } }> {
  const page = await db.query<OrderRow & { order_id: number }>(
    `SELECT o.order_id, o.order_ref, o.order_date::text AS order_date, cu.name AS customer, cu.city,
            count(*)::int AS lines, sum(i.quantity)::int AS units, round(sum(${LINE_TOTAL}), 2)::float8 AS total
       FROM orders o
       JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE ${ORDER_FILTER}
        AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::int))
      GROUP BY o.order_id, o.order_ref, o.order_date, cu.name, cu.city
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT $8`,
    [...filterParams(orgId, filters), cursor?.date ?? null, cursor?.id ?? null, limit + 1],
  );
  // We asked for one extra row: if it came back, there is another page.
  const rows = page.rows.slice(0, limit);
  const last = rows.at(-1);
  const next = page.rows.length > limit && last ? { date: last.order_date, id: last.order_id } : null;

  // A one-line summary of everything the filters match, so the model can answer
  // "how many, how much" without paging through every order.
  const summary = await db.query<{ orders: number; revenue: number }>(
    `SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(round(sum(${LINE_TOTAL}), 2), 0)::float8 AS revenue
       FROM orders o
       JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE ${ORDER_FILTER}`,
    filterParams(orgId, filters),
  );
  return { orders: rows.map(({ order_id: _id, ...row }) => row), next, matching: summary.rows[0] };
}

// ---------------------------------------------------------------------------
// get_sales_summary: totals grouped by month, product or customer
// ---------------------------------------------------------------------------

export const GROUPS = ["month", "product", "customer"] as const;
export type Group = (typeof GROUPS)[number];

// Shared filter: $1 company, $2 from, $3 to (exclusive).
const IN_RANGE = `o.org_id = $1 AND ($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date < $3::date)`;

// Which column becomes the group, and how the groups are ordered. Months read in
// date order; products and customers biggest first.
const GROUP_SQL: Record<Group, { key: string; groupBy?: string; join: string; order: string }> = {
  month: { key: `to_char(date_trunc('month', o.order_date), 'YYYY-MM')`, join: "", order: "1" },
  product: {
    key: "p.name",
    join: "JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id",
    order: "revenue DESC, 1",
  },
  customer: {
    // Names aren't unique (only emails are), so the group is the customer ID;
    // the name is only what is shown.
    key: "cu.name",
    groupBy: "cu.customer_id, cu.name",
    join: "JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id",
    order: "revenue DESC, 1",
  },
};

export interface SummaryRow {
  group: string;
  orders: number;
  units: number;
  revenue: number;
}

export async function salesSummary(
  db: Client,
  orgId: string,
  group: Group,
  range: { from?: string; to?: string },
  limit: number,
): Promise<{ rows: SummaryRow[]; groups: number; total: SummaryRow }> {
  const g = GROUP_SQL[group];
  // Totals per group, plus the number of groups, in one pass. The model gets the
  // top `limit` groups and is told how many more there are.
  const result = await db.query<SummaryRow & { group_count: number }>(
    `SELECT ${g.key} AS "group", count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units,
            round(sum(${LINE_TOTAL}), 2)::float8 AS revenue, count(*) OVER ()::int AS group_count
       FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
       ${g.join}
      WHERE ${IN_RANGE}
      GROUP BY ${g.groupBy ?? "1"} ORDER BY ${g.order} LIMIT $4`,
    [orgId, range.from ?? null, range.to ?? null, limit],
  );
  const total = await db.query<SummaryRow>(
    `SELECT 'all' AS "group", count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity), 0)::int AS units,
            coalesce(round(sum(${LINE_TOTAL}), 2), 0)::float8 AS revenue
       FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE ${IN_RANGE}`,
    [orgId, range.from ?? null, range.to ?? null],
  );
  return {
    rows: result.rows.map(({ group_count: _n, ...row }) => row),
    groups: result.rows[0]?.group_count ?? 0,
    total: total.rows[0],
  };
}

// ---------------------------------------------------------------------------
// create_order: one order and its lines, in the caller's transaction
// ---------------------------------------------------------------------------

export interface NewOrder {
  customerEmail: string;
  orderDate: string;
  lines: { product: string; quantity: number }[];
}

export interface CreatedOrder {
  order_ref: string;
  order_date: string;
  customer: string;
  lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
}

/** A readable, hard-to-guess reference, such as SO-20261208-K7Q2XD. */
export function newOrderRef(orderDate: string): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I to misread
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `SO-${orderDate.replaceAll("-", "")}-${[...bytes].map((b) => alphabet[b % alphabet.length]).join("")}`;
}

/**
 * Must run inside forTenant WITHOUT readOnly: forTenant's transaction is what makes
 * the order and its lines all-or-nothing. If any line fails, forTenant rolls back
 * and no order header is left behind.
 *
 * Step 15: the order's events (order.created, and sales.threshold_reached when this
 * order takes the month over the target) are written to the outbox in this SAME
 * transaction, so an order and its events commit together or not at all.
 * `causedBy` is the user whose action created it.
 */
export async function createOrder(db: Client, orgId: string, order: NewOrder, causedBy: string, orderRef: string = newOrderRef(order.orderDate)): Promise<CreatedOrder> {
  // The customer, by email. A customer of another company is invisible here (the
  // org_id filter and row-level security both hide it), so the answer is the
  // same "not found" whether the email is unknown or belongs to someone else.
  const customer = await db.query<{ customer_id: number; name: string }>(
    `SELECT customer_id, name FROM customers WHERE org_id = $1 AND lower(email) = lower($2)`,
    [orgId, order.customerEmail],
  );
  if (!customer.rows[0]) {
    throw new ToolProblem(
      "No customer with that email in your company. Check the spelling, or use list_orders or get_sales_summary (group_by customer) to see your customers.",
    );
  }

  // The products, by name, case-insensitive.
  const wanted = order.lines.map((l) => l.product.trim().toLowerCase());
  const products = await db.query<{ product_id: number; name: string; key: string }>(
    `SELECT product_id, name, lower(name) AS key FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])`,
    [orgId, wanted],
  );
  const byName = new Map(products.rows.map((p) => [p.key, p]));
  const missing = order.lines.filter((l) => !byName.has(l.product.trim().toLowerCase())).map((l) => `"${l.product}"`);
  if (missing.length) {
    throw new ToolProblem(
      `No product named ${missing.join(", ")} in your company's catalog. Use get_sales_summary with group_by product to see the exact names, then try again.`,
    );
  }

  const header = await db.query<{ order_id: number; order_ref: string }>(
    `INSERT INTO orders (org_id, order_ref, customer_id, order_date) VALUES ($1, $2, $3, $4::date) RETURNING order_id, order_ref`,
    [orgId, orderRef, customer.rows[0].customer_id, order.orderDate],
  );
  const orderId = header.rows[0].order_id;

  // Every line in ONE statement. unit_price is read from products.list_price by the
  // database at this moment, never taken from the model: the order keeps the price
  // it was sold at even if the catalog price changes later (step 5's design).
  const ids = order.lines.map((l) => byName.get(l.product.trim().toLowerCase())!.product_id);
  const quantities = order.lines.map((l) => l.quantity);
  const lines = await db.query<{ product: string; quantity: number; unit_price: number; line_total: number }>(
    `WITH added AS (
       INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, $2, p.product_id, v.quantity, p.list_price
         FROM unnest($3::int[], $4::int[]) AS v(product_id, quantity)
         JOIN products p ON p.org_id = $1 AND p.product_id = v.product_id
       RETURNING product_id, quantity, unit_price)
     SELECT p.name AS product, a.quantity, a.unit_price::float8 AS unit_price,
            round(a.quantity * a.unit_price, 2)::float8 AS line_total
       FROM added a JOIN products p ON p.org_id = $1 AND p.product_id = a.product_id
      ORDER BY p.name`,
    [orgId, orderId, ids, quantities],
  );
  if (lines.rows.length !== order.lines.length) {
    // Can't happen unless a product vanished mid-transaction; refuse rather than
    // save a partial order. Throwing rolls the whole order back.
    throw new Error("Not every order line was saved.");
  }

  const total = Math.round(lines.rows.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100;
  const created: CreatedOrder = { order_ref: header.rows[0].order_ref, order_date: order.orderDate, customer: customer.rows[0].name, lines: lines.rows, total };
  await recordOrderEvents(db, orgId, causedBy, created);
  return created;
}

/**
 * An order already saved under this reference, read back in createOrder's shape,
 * with its customer's email so a caller can check it is the order it expects.
 * Null if there is none. Used by submit_draft's retry (audit fix D).
 */
export async function findOrderByRef(db: Client, orgId: string, orderRef: string): Promise<(CreatedOrder & { customer_email: string }) | null> {
  const header = await db.query<{ order_id: number; order_date: string; customer: string; customer_email: string }>(
    `SELECT o.order_id, o.order_date::text AS order_date, cu.name AS customer, cu.email AS customer_email
       FROM orders o JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      WHERE o.org_id = $1 AND o.order_ref = $2`,
    [orgId, orderRef],
  );
  const h = header.rows[0];
  if (!h) return null;
  const lines = await db.query<{ product: string; quantity: number; unit_price: number; line_total: number }>(
    `SELECT p.name AS product, i.quantity, i.unit_price::float8 AS unit_price, round(i.quantity * i.unit_price, 2)::float8 AS line_total
       FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      WHERE i.org_id = $1 AND i.order_id = $2
      ORDER BY p.name`,
    [orgId, h.order_id],
  );
  const total = Math.round(lines.rows.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100;
  return { order_ref: orderRef, order_date: h.order_date, customer: h.customer, customer_email: h.customer_email, lines: lines.rows, total };
}

// ---------------------------------------------------------------------------
// open_order_form: the choices the order-form widget offers
// ---------------------------------------------------------------------------

export interface FormChoices {
  customers: { name: string; email: string; city: string }[];
  products: { name: string; list_price: number }[];
}

/** At most this many customers and products go to the widget, to keep the payload small. */
export const FORM_LIMIT = 200;

/**
 * Finds the one entry a user meant by a loose name, for the form's prefill.
 * An exact match (ignoring case) wins. Otherwise a name of at least 3 letters
 * matches an entry whose name contains it ("Basmati Rice" -> "Basmati Rice 5kg"),
 * but only when exactly one entry fits: an ambiguous name is left for the user
 * to pick, never guessed. The other direction ("Brown Rice" -> "Rice") is not
 * matched, because a longer name usually means a different product.
 */
export function matchOne<T>(entries: readonly T[], nameOf: (entry: T) => string, wanted: string): T | undefined {
  const query = wanted.trim().toLowerCase();
  const exact = entries.find((e) => nameOf(e).toLowerCase() === query);
  if (exact || query.length < 3) return exact;
  const fits = entries.filter((e) => nameOf(e).toLowerCase().includes(query));
  return fits.length === 1 ? fits[0] : undefined;
}

/**
 * The company's customers and products for the order form. Read-only: the widget
 * only shows them, and create_order checks every name and sets every price again.
 */
export async function orderFormChoices(db: Client, orgId: string): Promise<FormChoices> {
  const customers = await db.query<{ name: string; email: string; city: string }>(
    `SELECT name, email, city FROM customers WHERE org_id = $1 ORDER BY name LIMIT $2`,
    [orgId, FORM_LIMIT],
  );
  const products = await db.query<{ name: string; list_price: number }>(
    `SELECT name, list_price::float8 AS list_price FROM products WHERE org_id = $1 ORDER BY name LIMIT $2`,
    [orgId, FORM_LIMIT],
  );
  return { customers: customers.rows, products: products.rows };
}
