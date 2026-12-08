import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { builtinModules } from "node:module";
import { defineConfig } from "vitest/config";
import { testDatabaseUrl } from "./test/database-url.ts";

// Runs the tests inside the real Workers runtime (workerd via Miniflare), using the
// same wrangler.jsonc we deploy with, with a local D1 that starts empty and a fresh
// Postgres database that test/global-setup.ts creates and migrates for this run.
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
            BETTER_AUTH_URL: "http://localhost:8791",
            DATABASE_URL: testDatabaseUrl(),
          },
        },
      }),
    ],
    test: {
      globalSetup: ["./test/global-setup.ts"],
      setupFiles: ["./test/setup.ts"],
      // pg is CommonJS with relative require()s that the Workers test runtime can't
      // resolve on its own, so Vite pre-bundles it (a known issue of the plugin),
      // leaving Node's built-in modules to the runtime's Node.js compatibility.
      deps: { optimizer: { ssr: { enabled: true, include: ["pg"], rolldownOptions: { platform: "node" as const, external: [...builtinModules, /^node:/] } } } },
    },
  };
});
