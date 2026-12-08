// The test run's own database, on the Postgres in TEST_POSTGRES_URL (a local
// Docker Postgres by default), reached as three roles that mirror Neon:
//   * superuser (postgres): creates the database, and runs the query check
//     (test/query-check.test.ts), because a superuser skips row-level security;
//   * owner (learn_mcp_test_owner): owns the tables and runs the migrations,
//     like neondb_owner, but WITHOUT BYPASSRLS, so FORCE applies to it;
//   * connector (app_connector, made by migration 0005): what the Worker uses.
export const TEST_POSTGRES_URL = process.env.TEST_POSTGRES_URL ?? "postgresql://postgres:test@localhost:54329/postgres";
export const TEST_DATABASE = process.env.TEST_DATABASE ?? (process.env.TEST_DATABASE = `learn_mcp_test_${Date.now()}`);

export const TEST_OWNER = "learn_mcp_test_owner";
// Test-only passwords for a throwaway local database; never used anywhere else.
export const TEST_OWNER_PASSWORD = "test-owner-only";
export const TEST_CONNECTOR_PASSWORD = "test-connector-only";

function urlFor(user?: string, password?: string): string {
  const url = new URL(TEST_POSTGRES_URL);
  url.pathname = `/${TEST_DATABASE}`;
  if (user) url.username = user;
  if (password) url.password = password;
  return url.toString();
}

export const testSuperuserUrl = () => urlFor();
export const testOwnerUrl = () => urlFor(TEST_OWNER, TEST_OWNER_PASSWORD);
export const testConnectorUrl = () => urlFor("app_connector", TEST_CONNECTOR_PASSWORD);
