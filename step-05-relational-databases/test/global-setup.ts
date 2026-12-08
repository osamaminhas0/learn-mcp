// Runs once in Node before the tests: creates a brand-new Postgres database that
// this test run owns, applies the real migrations to it, and drops it afterwards.
// Tests talk to real Postgres, not a mock, because a mock can't catch wrong SQL.
//
// The server comes from TEST_POSTGRES_URL, by default a local Docker Postgres:
//   npm run test:db      (starts one on port 54329; stop it with `docker stop learn-mcp-test-pg`)
import pg from "pg";
import { applyMigrations } from "../scripts/migrations.ts";
import { TEST_DATABASE, TEST_POSTGRES_URL, testDatabaseUrl } from "./database-url.ts";

async function admin<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: TEST_POSTGRES_URL });
  client.on("error", () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new Error(`No Postgres for the tests at ${TEST_POSTGRES_URL.replace(/:[^:@/]+@/, ":***@")}. Start one with \`npm run test:db\`, or set TEST_POSTGRES_URL. (${(error as Error).message})`);
  }
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export default async function setup() {
  await admin((c) => c.query(`CREATE DATABASE ${TEST_DATABASE}`));
  const client = new pg.Client({ connectionString: testDatabaseUrl() });
  await client.connect();
  try {
    await applyMigrations(client, () => {});
  } finally {
    await client.end();
  }
  return async () => {
    await admin((c) => c.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`));
  };
}
