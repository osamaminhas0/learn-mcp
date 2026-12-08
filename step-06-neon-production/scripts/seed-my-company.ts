// npm run db:seed -- <your-sign-in-email> [--production] [--local]
// Copies the demo company's sample sales into YOUR company, so your signed-in
// account sees data in Claude and ChatGPT. It looks up your company in this step's
// D1 sign-in database (with wrangler), then copies rows by their natural keys.
// Safe to run twice: rows that already exist are skipped.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { databaseUrl } from "./migrations.ts";

const email = process.argv[2];
if (!email || !email.includes("@")) {
  console.error("Usage: npm run db:seed -- you@example.com   (the email you signed in with)");
  process.exit(1);
}
// --local reads companies from the local D1 (wrangler dev); --production writes to
// the production branch instead of the dev branch.
const local = process.argv.includes("--local");

// Parameters can't be bound through `wrangler d1 execute`, so allow only a plain email.
if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(email)) throw new Error("That does not look like an email address.");
// Run Wrangler with Node directly (no shell), so the SQL stays one argument on Windows too.
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url).href);
const output = execFileSync(
  process.execPath,
  [
    wrangler, "d1", "execute", "learn-mcp-step-06-auth", local ? "--local" : "--remote", "--json", "--command",
    `SELECT m.organizationId AS org_id, o.name AS org_name, m.role AS role FROM member m
     JOIN user u ON u.id = m.userId JOIN organization o ON o.id = m.organizationId
     WHERE lower(u.email) = lower('${email}') ORDER BY m.createdAt`,
  ],
  { encoding: "utf8" },
);
const companies = (JSON.parse(output) as { results: { org_id: string; org_name: string; role: string }[] }[])[0].results;
if (!companies.length) throw new Error(`No user with the email ${email} has a company yet. Connect the server once and sign up first.`);

const client = new pg.Client({ connectionString: databaseUrl() });
client.on("error", (error) => console.error("database connection error:", error.message));
await client.connect();
try {
  for (const { org_id, org_name } of companies) {
    await client.query("BEGIN");
    // Row-level security is FORCED, so even the owner sees only the company set in
    // app.tenant_id. Copying is two halves in one transaction: read the demo
    // company's rows as "demo", then switch to the target company and write them.
    // set_config(..., true) lasts only until COMMIT, like forTenant in the Worker.
    await client.query("SELECT set_config('app.tenant_id', 'demo', true)");
    const { rows: [demo] } = await client.query(`
      SELECT
        (SELECT coalesce(jsonb_agg(jsonb_build_object('name', name)), '[]') FROM categories WHERE org_id = 'demo') AS categories,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'category', c.name, 'list_price', p.list_price)), '[]')
           FROM products p JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id WHERE p.org_id = 'demo') AS products,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'email', email, 'city', city)), '[]') FROM customers WHERE org_id = 'demo') AS customers,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('order_ref', o.order_ref, 'email', c.email, 'order_date', o.order_date)), '[]')
           FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id WHERE o.org_id = 'demo') AS orders,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('order_ref', o.order_ref, 'product', p.name, 'quantity', i.quantity, 'unit_price', i.unit_price)), '[]')
           FROM order_items i JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
           JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id WHERE i.org_id = 'demo') AS items,
        (SELECT coalesce(jsonb_agg(to_jsonb(f) - 'row_id' - 'org_id'), '[]') FROM staging.flat_sales f WHERE org_id = 'demo') AS flat`);

    await client.query("SELECT set_config('app.tenant_id', $1, true)", [org_id]);
    // $1 is the target company. New ids are found through natural keys (names,
    // emails, order refs) among the target company's own rows. Safe to run twice.
    await client.query(
      `INSERT INTO categories (org_id, name) SELECT $1, name FROM jsonb_to_recordset($2::jsonb) AS x(name text)
       ON CONFLICT DO NOTHING`, [org_id, JSON.stringify(demo.categories)]);
    await client.query(
      `INSERT INTO products (org_id, category_id, name, list_price)
       SELECT $1, c.category_id, x.name, x.list_price FROM jsonb_to_recordset($2::jsonb) AS x(name text, category text, list_price numeric)
       JOIN categories c ON c.org_id = $1 AND c.name = x.category ON CONFLICT DO NOTHING`, [org_id, JSON.stringify(demo.products)]);
    await client.query(
      `INSERT INTO customers (org_id, name, email, city) SELECT $1, name, email, city
       FROM jsonb_to_recordset($2::jsonb) AS x(name text, email text, city text) ON CONFLICT DO NOTHING`, [org_id, JSON.stringify(demo.customers)]);
    await client.query(
      `INSERT INTO orders (org_id, order_ref, customer_id, order_date)
       SELECT $1, x.order_ref, c.customer_id, x.order_date FROM jsonb_to_recordset($2::jsonb) AS x(order_ref text, email text, order_date date)
       JOIN customers c ON c.org_id = $1 AND c.email = x.email ON CONFLICT DO NOTHING`, [org_id, JSON.stringify(demo.orders)]);
    await client.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, x.quantity, x.unit_price
       FROM jsonb_to_recordset($2::jsonb) AS x(order_ref text, product text, quantity integer, unit_price numeric)
       JOIN orders o ON o.org_id = $1 AND o.order_ref = x.order_ref
       JOIN products p ON p.org_id = $1 AND p.name = x.product ON CONFLICT DO NOTHING`, [org_id, JSON.stringify(demo.items)]);
    // The flat sheet too, so compare_designs has something to compare in your company.
    await client.query(
      `INSERT INTO staging.flat_sales (org_id, order_ref, order_date, customer_name, customer_email, customer_city,
                                       product_name, category, unit_price, quantity)
       SELECT $1, order_ref, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
       FROM jsonb_to_recordset($2::jsonb) AS x(order_ref text, order_date text, customer_name text, customer_email text,
            customer_city text, product_name text, category text, unit_price text, quantity text)
       WHERE NOT EXISTS (SELECT 1 FROM staging.flat_sales f WHERE f.org_id = $1)`, [org_id, JSON.stringify(demo.flat)]);
    const { rows } = await client.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [org_id]);
    await client.query("COMMIT");
    console.log(`${org_name} (${org_id}): ${rows[0].n} orders.`);
  }
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
