// Runs once in Node before the tests: creates a brand-new Postgres database that
// this test run owns, applies the real migrations to it AS THE OWNER ROLE (not the
// superuser, so FORCE ROW LEVEL SECURITY applies to it as it would on Neon), gives
// the connector role a test password, and drops the database afterwards.
// Tests talk to real Postgres, not a mock, because a mock can't catch wrong SQL
// or a missing policy.
//
// The server comes from TEST_POSTGRES_URL, by default a local Docker Postgres:
//   npm run test:db      (starts one on port 54329; stop it with `docker stop learn-mcp-test-pg`)
import pg from "pg";
import { applyMigrations } from "../scripts/migrations.ts";
import {
  TEST_CONNECTOR_PASSWORD,
  TEST_DATABASE,
  TEST_ENTERPRISE_DATABASE,
  TEST_OWNER,
  TEST_OWNER_PASSWORD,
  TEST_POSTGRES_URL,
  testEnterpriseOwnerUrl,
  testEnterpriseSuperuserUrl,
  testOwnerUrl,
  testSuperuserUrl,
} from "./database-url.ts";

async function withClient<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new Error(`No Postgres for the tests at ${url.replace(/:[^:@/]+@/, ":***@")}. Start one with \`npm run test:db\`, or set TEST_POSTGRES_URL. (${(error as Error).message})`);
  }
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export default async function setup() {
  // Roles belong to the whole Postgres server and outlive this run's database,
  // so create the owner once and reset what matters every time. CREATEROLE lets
  // it create app_connector in migration 0005, as neondb_owner does on Neon.
  await withClient(TEST_POSTGRES_URL, async (c) => {
    await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${TEST_OWNER}') THEN CREATE ROLE ${TEST_OWNER}; END IF;
    END $$`);
    await c.query(`ALTER ROLE ${TEST_OWNER} WITH LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD '${TEST_OWNER_PASSWORD}'`);
    await c.query(`CREATE DATABASE ${TEST_DATABASE} OWNER ${TEST_OWNER}`);
    await c.query(`CREATE DATABASE ${TEST_ENTERPRISE_DATABASE} OWNER ${TEST_OWNER}`);
  });
  // On Neon the owner may create pgvector; on a plain Postgres only a superuser
  // can, so the superuser adds it first and migration 0008's IF NOT EXISTS skips it.
  for (const url of [testSuperuserUrl(), testEnterpriseSuperuserUrl()]) {
    await withClient(url, (c) => c.query("CREATE EXTENSION IF NOT EXISTS vector"));
  }
  // Both tenant databases get the same migrations, as db:migrate:all does on Neon.
  for (const url of [testOwnerUrl(), testEnterpriseOwnerUrl()]) {
    await withClient(url, async (c) => {
      await applyMigrations(c, () => {});
      await c.query(`ALTER ROLE app_connector WITH PASSWORD '${TEST_CONNECTOR_PASSWORD}'`);
    });
  }
  return async () => {
    await withClient(TEST_POSTGRES_URL, async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
      await c.query(`DROP DATABASE IF EXISTS ${TEST_ENTERPRISE_DATABASE} WITH (FORCE)`);
    });
  };
}
