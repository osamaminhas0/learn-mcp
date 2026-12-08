// npm run db:migrate: applies any new migrations to the database in DATABASE_URL
// (or .dev.vars). Point it at a branch, never at a database another step uses.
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
