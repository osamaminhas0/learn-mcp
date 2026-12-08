// npm run db:seed -- <your-sign-in-email>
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
const local = process.argv.includes("--local");

// Parameters can't be bound through `wrangler d1 execute`, so allow only a plain email.
if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(email)) throw new Error("That does not look like an email address.");
// Run Wrangler with Node directly (no shell), so the SQL stays one argument on Windows too.
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url).href);
const output = execFileSync(
  process.execPath,
  [
    wrangler, "d1", "execute", "learn-mcp-step-05-auth", local ? "--local" : "--remote", "--json", "--command",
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
    // $1 is the target company. Every insert reads from the demo company and maps
    // the new ids through natural keys (names, emails, order refs).
    await client.query(
      `INSERT INTO categories (org_id, name) SELECT $1, name FROM categories WHERE org_id = 'demo'
       ON CONFLICT DO NOTHING`, [org_id]);
    await client.query(
      `INSERT INTO products (org_id, category_id, name, list_price)
       SELECT $1, tc.category_id, p.name, p.list_price
       FROM products p JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
       JOIN categories tc ON tc.org_id = $1 AND tc.name = c.name
       WHERE p.org_id = 'demo' ON CONFLICT DO NOTHING`, [org_id]);
    await client.query(
      `INSERT INTO customers (org_id, name, email, city) SELECT $1, name, email, city FROM customers WHERE org_id = 'demo'
       ON CONFLICT DO NOTHING`, [org_id]);
    await client.query(
      `INSERT INTO orders (org_id, order_ref, customer_id, order_date)
       SELECT $1, o.order_ref, tc.customer_id, o.order_date
       FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
       JOIN customers tc ON tc.org_id = $1 AND tc.email = c.email
       WHERE o.org_id = 'demo' ON CONFLICT DO NOTHING`, [org_id]);
    await client.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, t_o.order_id, t_p.product_id, i.quantity, i.unit_price
       FROM order_items i
       JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
       JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       JOIN orders t_o ON t_o.org_id = $1 AND t_o.order_ref = o.order_ref
       JOIN products t_p ON t_p.org_id = $1 AND t_p.name = p.name
       WHERE i.org_id = 'demo' ON CONFLICT DO NOTHING`, [org_id]);
    // The flat sheet too, so compare_designs has something to compare in your company.
    await client.query(
      `INSERT INTO staging.flat_sales (org_id, order_ref, order_date, customer_name, customer_email, customer_city,
                                       product_name, category, unit_price, quantity)
       SELECT $1, order_ref, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
       FROM staging.flat_sales f WHERE f.org_id = 'demo'
         AND NOT EXISTS (SELECT 1 FROM staging.flat_sales x WHERE x.org_id = $1)`, [org_id]);
    await client.query("COMMIT");
    const { rows } = await client.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [org_id]);
    console.log(`${org_name} (${org_id}): ${rows[0].n} orders.`);
  }
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
