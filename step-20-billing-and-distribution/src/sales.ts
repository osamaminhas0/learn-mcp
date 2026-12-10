import type { Client } from "pg";

// Every query the tools can run lives in this file. Each one is fixed SQL that we
// wrote and reviewed, with $1, $2... parameters: the model picks WHICH question to
// ask, never the SQL. $1 is always the caller's company (org_id from the verified
// token), so every query sees only that company's rows.

// ---------------------------------------------------------------------------
// describe_schema
// ---------------------------------------------------------------------------

/** The business tables, with a one-line job each, in the order a person reads them. */
const TABLES: Record<string, string> = {
  customers: "The shops and restaurants that buy from the company. One row per customer; the city lives only here.",
  categories: "Product groups such as Spices or Pulses. A category is named once.",
  products: "The catalog. Each product belongs to one category and has a current list price.",
  orders: "One row per order: which customer, on which date. The order's lines are in order_items.",
  order_items: "One row per product in an order, with the quantity and the price it was SOLD at (kept on purpose: it must not change when list_price does).",
};

export interface TableDescription {
  name: string;
  purpose: string;
  rows: number;
  columns: { name: string; type: string; nullable: boolean }[];
  primaryKey: string[];
  foreignKeys: { columns: string[]; references: string }[];
}

export async function describeSchema(db: Client, orgId: string): Promise<TableDescription[]> {
  const names = Object.keys(TABLES);
  const columns = await db.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
    `SELECT table_name, column_name, data_type, is_nullable
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])
      ORDER BY table_name, ordinal_position`,
    [names],
  );
  // Primary and foreign keys from the catalog, with their columns in key order.
  const keys = await db.query<{ table_name: string; kind: string; cols: string[]; ref_table: string | null; ref_cols: string[] | null }>(
    `SELECT c.conrelid::regclass::text AS table_name, c.contype AS kind,
            ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, i)
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.i) AS cols,
            c.confrelid::regclass::text AS ref_table,
            ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, i)
                  JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.i) AS ref_cols
       FROM pg_constraint c
      WHERE c.contype IN ('p', 'f') AND c.connamespace = 'public'::regnamespace
        AND c.conrelid::regclass::text = ANY($1::text[])`,
    [names],
  );
  // Row counts for THIS company only.
  const counts = await db.query<{ t: string; n: number }>(
    `SELECT 'customers' AS t, count(*)::int AS n FROM customers WHERE org_id = $1
     UNION ALL SELECT 'categories', count(*)::int FROM categories WHERE org_id = $1
     UNION ALL SELECT 'products', count(*)::int FROM products WHERE org_id = $1
     UNION ALL SELECT 'orders', count(*)::int FROM orders WHERE org_id = $1
     UNION ALL SELECT 'order_items', count(*)::int FROM order_items WHERE org_id = $1`,
    [orgId],
  );

  return names.map((name) => ({
    name,
    purpose: TABLES[name],
    rows: counts.rows.find((r) => r.t === name)?.n ?? 0,
    columns: columns.rows
      .filter((c) => c.table_name === name)
      .map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.is_nullable === "YES" })),
    primaryKey: keys.rows.find((k) => k.table_name === name && k.kind === "p")?.cols ?? [],
    foreignKeys: keys.rows
      .filter((k) => k.table_name === name && k.kind === "f")
      .map((k) => ({ columns: k.cols, references: `${k.ref_table}(${(k.ref_cols ?? []).join(", ")})` })),
  }));
}

// ---------------------------------------------------------------------------
// answer_business_question
// ---------------------------------------------------------------------------

export const QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "orders_per_customer",
  "sold_below_list_price",
  "slow_moving_products",
  "inactive_customers",
] as const;
export type Question = (typeof QUESTIONS)[number];

/** What each question answers, shown to the model in the tool description. */
export const QUESTION_HELP: Record<Question, string> = {
  monthly_revenue: "revenue and order count per month",
  top_products: "products ranked by revenue, with units sold",
  best_customers: "customers ranked by revenue, with order count",
  revenue_by_category: "revenue and units per product category",
  revenue_by_city: "revenue per customer city",
  average_order_value: "average order value per month",
  orders_per_customer: "how many orders each customer placed, and their last order date",
  sold_below_list_price: "products whose sold price was below today's list price (sold before a price rise)",
  slow_moving_products: "products ranked by fewest units sold",
  inactive_customers: "customers ranked by days since their last order (as of the 'to' date, or today)",
};

// Shared filter: $1 company, $2 from (inclusive), $3 to (exclusive). NULL means no limit.
const IN_RANGE = `o.org_id = $1 AND ($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date < $3::date)`;
// Revenue is quantity times the price each line was SOLD at.
const LINE_TOTAL = `i.quantity * i.unit_price`;

// $4 is the row limit. Money comes back as float8 rounded to 2 places, so JSON gets numbers.
const SQL: Record<Question, string> = {
  monthly_revenue: `
    SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
           count(DISTINCT o.order_id)::int AS orders, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
      FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE ${IN_RANGE}
     GROUP BY 1 ORDER BY 1 LIMIT $4`,
  top_products: `
    SELECT p.name AS product, c.name AS category, sum(i.quantity)::int AS units, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
      FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE ${IN_RANGE}
     GROUP BY p.name, c.name ORDER BY revenue DESC, product LIMIT $4`,
  best_customers: `
    SELECT cu.name AS customer, cu.city, count(DISTINCT o.order_id)::int AS orders, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
      FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
     WHERE ${IN_RANGE}
     GROUP BY cu.customer_id, cu.name, cu.city ORDER BY revenue DESC, customer, cu.customer_id LIMIT $4`,
  revenue_by_category: `
    SELECT c.name AS category, sum(i.quantity)::int AS units, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
      FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE ${IN_RANGE}
     GROUP BY c.name ORDER BY revenue DESC, category LIMIT $4`,
  revenue_by_city: `
    SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
      FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
     WHERE ${IN_RANGE}
     GROUP BY cu.city ORDER BY revenue DESC, city LIMIT $4`,
  average_order_value: `
    SELECT month, count(*)::int AS orders, round(avg(total), 2)::float8 AS average_order_value
      FROM (SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month, sum(${LINE_TOTAL}) AS total
              FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
             WHERE ${IN_RANGE}
             GROUP BY o.order_id, o.order_date) per_order
     GROUP BY month ORDER BY month LIMIT $4`,
  orders_per_customer: `
    SELECT cu.name AS customer, count(o.order_id)::int AS orders, max(o.order_date)::text AS last_order
      FROM customers cu
      JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
     WHERE ${IN_RANGE}
     GROUP BY cu.customer_id, cu.name ORDER BY orders DESC, customer, cu.customer_id LIMIT $4`,
  sold_below_list_price: `
    SELECT p.name AS product, p.list_price::float8 AS list_price, min(i.unit_price)::float8 AS lowest_sold_price,
           sum(i.quantity)::int AS units_sold_below_list
      FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
     WHERE ${IN_RANGE} AND i.unit_price < p.list_price
     GROUP BY p.name, p.list_price ORDER BY units_sold_below_list DESC, product LIMIT $4`,
  slow_moving_products: `
    SELECT p.name AS product, coalesce(sum(s.quantity), 0)::int AS units
      FROM products p
      LEFT JOIN (SELECT i.org_id, i.product_id, i.quantity
                   FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
                  WHERE ${IN_RANGE}) s ON s.org_id = p.org_id AND s.product_id = p.product_id
     WHERE p.org_id = $1
     GROUP BY p.name ORDER BY units, product LIMIT $4`,
  inactive_customers: `
    SELECT cu.name AS customer, cu.city, max(o.order_date)::text AS last_order,
           (coalesce($3::date, current_date) - max(o.order_date))::int AS days_since_last_order
      FROM customers cu
      JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
     WHERE ${IN_RANGE}
     GROUP BY cu.customer_id, cu.name, cu.city ORDER BY days_since_last_order DESC, customer, cu.customer_id LIMIT $4`,
};

export async function answerQuestion(
  db: Client,
  orgId: string,
  question: Question,
  range: { from?: string; to?: string },
  limit: number,
): Promise<Record<string, unknown>[]> {
  const result = await db.query(SQL[question], [orgId, range.from ?? null, range.to ?? null, limit]);
  return result.rows;
}

// ---------------------------------------------------------------------------
// compare_designs
// ---------------------------------------------------------------------------

export const COMPARISONS = ["customer_cities", "revenue_by_customer", "order_count", "products_by_category"] as const;
export type Comparison = (typeof COMPARISONS)[number];

export interface ComparisonResult {
  comparison: Comparison;
  flat: Record<string, unknown>[];
  normalized: Record<string, unknown>[];
  anomalies: string[];
}

export async function compareDesigns(db: Client, orgId: string, comparison: Comparison): Promise<ComparisonResult> {
  switch (comparison) {
    case "customer_cities": {
      // The flat sheet keeps a city on every row, so a customer can have several.
      const flat = await db.query<{ customer: string; cities: string[] }>(
        `SELECT customer_name AS customer, array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_name ORDER BY customer_name`,
        [orgId],
      );
      const normalized = await db.query(`SELECT name AS customer, city FROM customers WHERE org_id = $1 ORDER BY name`, [orgId]);
      const anomalies = flat.rows
        .filter((r) => r.cities.length > 1)
        .map((r) => `Update anomaly: the flat sheet lists ${r.customer} in ${r.cities.length} cities (${r.cities.join(", ")}), because the city was retyped on every row and only some rows were changed. The customers table stores it once.`);
      return { comparison, flat: flat.rows, normalized: normalized.rows, anomalies };
    }
    case "revenue_by_customer": {
      // A cell like "2450; 3300" can't be multiplied, so a naive sum on the flat sheet
      // has to skip those rows. The normalized tables have one typed value per cell.
      const flat = await db.query<{ customer: string; revenue: number; rows_skipped: number }>(
        `SELECT customer_name AS customer,
                round(coalesce(sum(unit_price::numeric * quantity::numeric) FILTER (WHERE unit_price !~ ';'), 0), 2)::float8 AS revenue,
                (count(*) FILTER (WHERE unit_price ~ ';'))::int AS rows_skipped
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_name ORDER BY customer_name`,
        [orgId],
      );
      const normalized = await db.query<{ customer: string; revenue: number }>(
        `SELECT cu.name AS customer, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
           FROM customers cu
           JOIN orders o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
           JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE cu.org_id = $1 GROUP BY cu.name ORDER BY cu.name`,
        [orgId],
      );
      const anomalies = flat.rows
        .filter((r) => r.rows_skipped > 0)
        .map((r) => {
          const right = normalized.rows.find((n) => n.customer === r.customer)?.revenue ?? 0;
          return `${r.customer}: the flat sheet gives ${r.revenue} but the true total is ${right}, because ${r.rows_skipped} row(s) hold several products and prices in one cell (a first normal form violation) and can't be added up.`;
        });
      return { comparison, flat: flat.rows, normalized: normalized.rows, anomalies };
    }
    case "order_count": {
      const flat = await db.query<{ rows: number; distinct_order_refs: number }>(
        `SELECT count(*)::int AS rows, count(DISTINCT order_ref)::int AS distinct_order_refs
           FROM staging.flat_sales WHERE org_id = $1`,
        [orgId],
      );
      const normalized = await db.query<{ orders: number; order_lines: number }>(
        `SELECT (SELECT count(*)::int FROM orders WHERE org_id = $1) AS orders,
                (SELECT count(*)::int FROM order_items WHERE org_id = $1) AS order_lines`,
        [orgId],
      );
      const f = flat.rows[0];
      const n = normalized.rows[0];
      const anomalies = [
        `Counting rows in the flat sheet gives ${f.rows} "orders", but there are ${n.orders}: one order spreads over several rows. And the sheet has ${f.rows} rows for ${n.order_lines} order lines, because some rows pack several lines into one.`,
      ];
      return { comparison, flat: flat.rows, normalized: normalized.rows, anomalies };
    }
    case "products_by_category": {
      // Multi-value cells create "products" such as "Basmati Rice 5kg; Cooking Oil 5L".
      const flat = await db.query<{ category: string; products: number }>(
        `SELECT category, count(DISTINCT product_name)::int AS products
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY category ORDER BY category`,
        [orgId],
      );
      const normalized = await db.query(
        `SELECT c.name AS category, count(p.product_id)::int AS products
           FROM categories c LEFT JOIN products p ON p.org_id = c.org_id AND p.category_id = c.category_id
          WHERE c.org_id = $1 GROUP BY c.name ORDER BY c.name`,
        [orgId],
      );
      const bogus = flat.rows.filter((r) => r.category.includes(";"));
      const anomalies = bogus.length
        ? [`The flat sheet invents ${bogus.length} "categories" such as "${bogus[0].category}", because several categories were typed into one cell. The categories table has one row per real category.`]
        : [];
      return { comparison, flat: flat.rows, normalized: normalized.rows, anomalies };
    }
  }
}
