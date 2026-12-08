// npm run db:make-dedicated -- <admin-email> "<company name>" [--production] [--local]
//
// Places ONE company on the dedicated (enterprise) tier:
//   1. finds the company in this step's D1 sign-in database (by an admin's email
//      and the company's exact name), so no company ID is typed by hand;
//   2. refuses if the company already has business rows in the shared database:
//      moving a company WITH data is a planned migration (TENANCY.md, rule 4);
//   3. gives the company the sample sales in the DEDICATED database;
//   4. writes its row in the shared database's tenants table (tier dedicated,
//      binding HYPERDRIVE_ENTERPRISE), as the owner, with the company set;
//   5. deletes its cached placement from Workers KV, so the very next call routes
//      to the dedicated database.
// --production uses the production branches and the deployed KV; --local reads
// the local D1 and KV of `npm run dev`.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { copyDemoInto } from "./demo-data.ts";
import { databaseUrl, TENANT_DATABASES } from "./migrations.ts";

const [email, companyName] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!email || !companyName) {
  console.error('Usage: npm run db:make-dedicated -- admin@example.com "Company name" [--production] [--local]');
  process.exit(1);
}
// Parameters can't be bound through `wrangler d1 execute`, so allow only plain values.
if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(email)) throw new Error("That does not look like an email address.");
if (!/^[\p{L}\p{N} .,&'()_-]{1,100}$/u.test(companyName)) throw new Error("Use only letters, digits, spaces and . , & ' ( ) _ - in the company name.");
const production = process.argv.includes("--production");
const local = process.argv.includes("--local");
const [shared, dedicated] = TENANT_DATABASES;

const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url).href);
const runWrangler = (args: string[]) => execFileSync(process.execPath, [wrangler, ...args], { encoding: "utf8" });

// 1. The company, by an ADMIN's email and its name.
const quoted = companyName.replace(/'/g, "''");
const output = runWrangler([
  "d1", "execute", "learn-mcp-step-15-auth", local ? "--local" : "--remote", "--json", "--command",
  `SELECT o.id AS org_id, m.role AS role FROM member m JOIN user u ON u.id = m.userId JOIN organization o ON o.id = m.organizationId
   WHERE lower(u.email) = lower('${email}') AND o.name = '${quoted}'`,
]);
const [company] = (JSON.parse(output) as { results: { org_id: string; role: string }[] }[])[0].results;
if (!company) throw new Error(`${email} is not in a company named "${companyName}".`);
if (!/\b(admin|owner)\b/.test(company.role)) throw new Error(`${email} is not an admin of "${companyName}".`);
const orgId = company.org_id;

async function withOwner<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error("database connection error:", error.message));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// 2. No business rows in the shared database (a move needs the planned migration).
await withOwner(databaseUrl(shared, production), async (client) => {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]);
  await client.query("COMMIT");
  if (rows[0].n > 0) throw new Error(`"${companyName}" already has ${rows[0].n} orders in the shared database. Moving a company with data is a planned migration (TENANCY.md); this script only places a new one.`);
});

// 3. Sample sales in the dedicated database.
const orders = await withOwner(databaseUrl(dedicated, production), (client) => copyDemoInto(client, orgId));

// 4. The tenants row, in the shared database (where the router reads it).
await withOwner(databaseUrl(shared, production), async (client) => {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query(
    `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'dedicated', $2)
     ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, database_binding = EXCLUDED.database_binding`,
    [orgId, dedicated.binding],
  );
  await client.query("COMMIT");
});

// 5. Forget the cached placement.
runWrangler(["kv", "key", "delete", `org:${orgId}:tenant`, "--binding", "TENANT_KV", local ? "--local" : "--remote"]);

console.log(`"${companyName}" is now on the dedicated tier (${dedicated.binding}) with ${orders} sample orders.`);
