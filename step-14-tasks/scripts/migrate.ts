// npm run db:migrate [-- --production] [--enterprise]: applies any new migrations, as the owner role,
// to ONE tenant database's dev branch (DATABASE_URL in .env) or production branch
// (DATABASE_URL_PRODUCTION); --enterprise picks the dedicated database. To migrate
// every tenant database at once, use npm run db:migrate:all.
// Point them at this step's branches, never at a database another step uses.
import pg from "pg";
import { applyMigrations, databaseUrl } from "./migrations.ts";

const client = new pg.Client({ connectionString: databaseUrl() });
client.on("error", (error) => console.error("database connection error:", error.message));
await client.connect();
try {
  const applied = await applyMigrations(client);
  console.log(applied.length ? `Done: ${applied.length} migration(s) applied.` : "Nothing to do: the database is up to date.");
} finally {
  await client.end();
}
