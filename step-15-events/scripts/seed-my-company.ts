// npm run db:seed -- <your-sign-in-email> [--production] [--local]
// Copies the demo company's sample sales into YOUR company, so your signed-in
// account sees data in Claude and ChatGPT. It looks up your company in this step's
// D1 sign-in database (with wrangler), then copies rows by their natural keys.
// Safe to run twice: rows that already exist are skipped.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { copyDemoInto } from "./demo-data.ts";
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
    wrangler, "d1", "execute", "learn-mcp-step-15-auth", local ? "--local" : "--remote", "--json", "--command",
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
    const orders = await copyDemoInto(client, org_id);
    console.log(`${org_name} (${org_id}): ${orders} orders.`);
  }
} finally {
  await client.end();
}
