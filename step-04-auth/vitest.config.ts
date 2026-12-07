import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd via Miniflare), using the
// same wrangler.jsonc we deploy with, with a local D1 and KV that start empty.
export default defineConfig(async () => {
  // The auth tables' SQL, applied to the test D1 by test/setup.ts before the tests run.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only values, so the tests need no .dev.vars and never see a real secret.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-7c1e",
            BETTER_AUTH_URL: "http://localhost:8790",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
