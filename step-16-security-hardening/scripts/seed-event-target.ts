// npm run db:seed-event-target -- <your-sign-in-email> [--production] [--local]
//
// Step 15: makes sales.threshold_reached easy to see. For each company of this
// user, it reads THIS month's sales total (UTC) from the company's own database
// (shared or dedicated, as the tenants row says) and saves a new playbook version
// whose monthly_sales_target is a little above it. Then one ordinary order this
// month crosses the target, and the server writes the event (once).
// It keeps the playbook's product terms and sign-off steps; only the target changes.
// Run it AFTER db:seed (and db:make-dedicated for a dedicated company).
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { databaseUrl, TENANT_DATABASES } from "./migrations.ts";

const email = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(email)) {
  console.error("Usage: npm run db:seed-event-target -- you@example.com [--production]");
  process.exit(1);
}
const local = process.argv.includes("--local");
const production = process.argv.includes("--production");
const [shared, dedicated] = TENANT_DATABASES;

/** How far above this month's total the target goes: one mid-sized order crosses it. */
const HEADROOM = 20_000;

const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url).href);
const output = execFileSync(
  process.execPath,
  [
    wrangler, "d1", "execute", "learn-mcp-step-16-auth", local ? "--local" : "--remote", "--json", "--command",
    `SELECT m.organizationId AS org_id, o.name AS org_name FROM member m
     JOIN user u ON u.id = m.userId JOIN organization o ON o.id = m.organizationId
     WHERE lower(u.email) = lower('${email}') ORDER BY m.createdAt`,
  ],
  { encoding: "utf8" },
);
const companies = (JSON.parse(output) as { results: { org_id: string; org_name: string }[] }[])[0].results;
if (!companies.length) throw new Error(`No user with the email ${email} has a company yet. Connect the server once and sign up first.`);

/** Runs `work` as the owner in one transaction with the company set (RLS is forced on the owner too). */
async function asCompany<T>(url: string, orgId: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error("database connection error:", error.message));
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

const month = new Date().toISOString().slice(0, 7);
for (const { org_id: orgId, org_name: name } of companies) {
  // Which database holds this company's orders: the tenants row lives in the shared one.
  const tier = await asCompany(databaseUrl(shared, production), orgId, async (c) =>
    (await c.query<{ tier: string }>("SELECT tier FROM tenants WHERE org_id = $1", [orgId])).rows[0]?.tier ?? "shared",
  );
  const url = databaseUrl(tier === "dedicated" ? dedicated : shared, production);
  const result = await asCompany(url, orgId, async (c) => {
    const total = Number(
      (
        await c.query<{ total: string }>(
          `SELECT coalesce(sum(i.quantity * i.unit_price), 0) AS total
             FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
            WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date < ($2::date + interval '1 month')`,
          [orgId, `${month}-01`],
        )
      ).rows[0].total,
    );
    // Already announced this month? Then a new target can't fire again (one event per month).
    const fired = (await c.query("SELECT 1 FROM event_outbox WHERE org_id = $1 AND event_id = $2", [orgId, `evt_threshold_${month}`])).rowCount;
    const target = Math.ceil((total + HEADROOM) / 10_000) * 10_000;
    const latest = (
      await c.query<{ product_terms: string[]; sign_off_steps: string[] }>(
        "SELECT product_terms, sign_off_steps FROM company_playbook WHERE org_id = $1 ORDER BY version DESC LIMIT 1",
        [orgId],
      )
    ).rows[0];
    await c.query(
      `INSERT INTO company_playbook (org_id, monthly_sales_target, product_terms, sign_off_steps, changed_by) VALUES ($1, $2, $3, $4, 'seed-event-target')`,
      [orgId, target, latest?.product_terms ?? [], latest?.sign_off_steps ?? []],
    );
    return { total, target, fired: !!fired };
  });
  console.log(
    `${name} (${tier}): ${month} sales so far ${result.total.toLocaleString("en-US")} PKR; monthly_sales_target set to ${result.target.toLocaleString("en-US")} PKR. ` +
      (result.fired
        ? `Note: sales.threshold_reached already fired for ${month}, so it won't fire again this month.`
        : `An order dated this month worth at least ${(result.target - result.total).toLocaleString("en-US")} PKR crosses it.`),
  );
}
