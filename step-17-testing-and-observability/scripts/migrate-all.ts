// npm run db:migrate:all [-- --production]
// Applies every pending migration to EVERY tenant database (the shared one and
// each dedicated one), as the owner role, one after another. It stops at the
// first failure and says which database failed, so no database is silently left
// behind (a dedicated database two migrations behind would break its company's
// tools, but not anyone else's, so nobody would notice).
import pg from "pg";
import { applyMigrations, databaseUrl, TENANT_DATABASES } from "./migrations.ts";

const production = process.argv.includes("--production");
for (const database of TENANT_DATABASES) {
  const client = new pg.Client({ connectionString: databaseUrl(database, production) });
  client.on("error", (error) => console.error(`${database.name}: connection error:`, error.message));
  await client.connect();
  try {
    const applied = await applyMigrations(client, (line) => console.log(`${database.name}: ${line}`));
    console.log(`${database.name} (${production ? "production" : "dev"}): ${applied.length ? `${applied.length} migration(s) applied` : "up to date"}.`);
  } catch (error) {
    console.error(`${database.name} (${production ? "production" : "dev"}) FAILED: ${(error as Error).message}`);
    process.exitCode = 1;
    break;
  } finally {
    await client.end();
  }
}
