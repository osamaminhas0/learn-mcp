// npm run db:connector-password [-- --production | --staging] [--enterprise]
//
// Gives the app_connector role (made by migration 0005) a new random password on
// one branch, and writes its connection string to the git-ignored .env:
//   dev branch  -> CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE, which
//                  `wrangler dev` uses for the HYPERDRIVE binding on your machine
//   production  -> CONNECTOR_URL_PRODUCTION, which you give to
//                  `wrangler hyperdrive create`, then delete from .env
// The password is never printed. Run it again any time to rotate the password.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { databaseUrl, selectedDatabase, STAGING, TARGET_NAME, writeEnvFile } from "./migrations.ts";

const production = process.argv.includes("--production");
const ownerUrl = databaseUrl();
// base64url has only letters, digits, - and _, so it is safe in a URL and in SQL.
const password = randomBytes(24).toString("base64url");

const client = new pg.Client({ connectionString: ownerUrl });
client.on("error", (error) => console.error("database connection error:", error.message));
await client.connect();
try {
  const { rows } = await client.query<{ rolbypassrls: boolean }>("SELECT rolbypassrls FROM pg_roles WHERE rolname = 'app_connector'");
  if (!rows[0]) throw new Error("No app_connector role on this branch yet. Run `npm run db:migrate` first.");
  if (rows[0].rolbypassrls) throw new Error("app_connector has BYPASSRLS, which skips every policy. Recreate it with migration 0005, not in the Neon console.");
  // ALTER ROLE can't take a $1 parameter, so the value is quoted by the driver.
  await client.query(`ALTER ROLE app_connector WITH PASSWORD ${client.escapeLiteral(password)}`);
} finally {
  await client.end();
}

// Same host and database as the owner's string; only the user and password change.
// Hyperdrive wants the direct host (no -pooler): it does the pooling itself.
const url = new URL(ownerUrl);
url.username = "app_connector";
url.password = password;
url.hostname = url.hostname.replace("-pooler.", ".");
// One key per tenant database: the dev branch's string feeds that database's
// local Hyperdrive binding (CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING>).
const { binding, name } = selectedDatabase();
const key = production || STAGING ? `CONNECTOR_URL_${STAGING ? "STAGING" : "PRODUCTION"}${binding === "HYPERDRIVE" ? "" : "_" + name.toUpperCase()}` : `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
writeEnvFile(key, url.toString());
console.log(`New app_connector password set on the ${name} database's ${TARGET_NAME} branch; its connection string is in .env as ${key}.`);
