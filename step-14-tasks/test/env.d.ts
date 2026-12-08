import type { D1Migration } from "cloudflare:test";

// Test-only bindings added in vitest.config.ts.
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      TEST_OWNER_URL: string;
      TEST_SUPERUSER_URL: string;
      TEST_ENTERPRISE_OWNER_URL: string;
      TEST_ENTERPRISE_SUPERUSER_URL: string;
    }
  }
}

