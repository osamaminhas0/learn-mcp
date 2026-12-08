// The test run's own database: a fresh name per run, on the Postgres in TEST_POSTGRES_URL.
export const TEST_POSTGRES_URL = process.env.TEST_POSTGRES_URL ?? "postgresql://postgres:test@localhost:54329/postgres";
export const TEST_DATABASE = process.env.TEST_DATABASE ?? (process.env.TEST_DATABASE = `learn_mcp_test_${Date.now()}`);

export function testDatabaseUrl(): string {
  const url = new URL(TEST_POSTGRES_URL);
  url.pathname = `/${TEST_DATABASE}`;
  return url.toString();
}
