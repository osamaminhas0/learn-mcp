import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { builtinModules } from "node:module";
import { defineConfig } from "vitest/config";
import {
  testConnectorUrl,
  testEnterpriseConnectorUrl,
  testEnterpriseOwnerUrl,
  testEnterpriseSuperuserUrl,
  testOwnerUrl,
  testSuperuserUrl,
} from "./test/database-url.ts";

// Runs the tests inside the real Workers runtime (workerd via Miniflare), using the
// same wrangler.jsonc we deploy with, with a local D1 that starts empty and a fresh
// Postgres database that test/global-setup.ts creates and migrates for this run.
// The HYPERDRIVE binding points straight at that database as app_connector, the
// same role the deployed Worker uses through Hyperdrive.
export default defineConfig(async () => {
  // Wrangler reads a Hyperdrive binding's local connection string from this
  // variable (the same one .env sets for `npm run dev`).
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = testConnectorUrl();
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = testEnterpriseConnectorUrl();
  // The auth tables' SQL, applied to the test D1 by test/setup.ts before the tests run.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        // The AI binding would otherwise reach Cloudflare; tests use the test embedder instead.
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only values, so the tests need no .dev.vars and never see a real secret.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-7c1e",
            BETTER_AUTH_URL: "http://localhost:8803",
            // Step 16: signs confirmation state. Test-only, at least 32 bytes.
            CONFIRM_SECRET: "test-only-confirm-secret-0123456789abcdef",
            // Offline embeddings: the tests never call Workers AI (src/embed.ts).
            EMBEDDER: "test",
            // Step 13: a short cool-off, still long enough for a test to demote the approver in it.
            REPORT_PUBLISH_DELAY: "3 seconds",
            // Step 20: Stripe test values. The secret key is fake; every call to
            // api.stripe.com is intercepted by the tests (test/billing.test.ts).
            STRIPE_SECRET_KEY: "sk_test_only_not_a_real_key_0000000000",
            STRIPE_WEBHOOK_SECRET: "whsec_test_only_0123456789abcdef",
            STRIPE_PRICE_PRO: "price_test_pro",
            STRIPE_PRICE_TEAM: "price_test_team",
            // Test setup only: loading fixtures as the owner (row-level security
            // forced on it), and the query check as a superuser (skips it).
            TEST_OWNER_URL: testOwnerUrl(),
            TEST_SUPERUSER_URL: testSuperuserUrl(),
            TEST_ENTERPRISE_OWNER_URL: testEnterpriseOwnerUrl(),
            TEST_ENTERPRISE_SUPERUSER_URL: testEnterpriseSuperuserUrl(),
          },
          hyperdrives: { HYPERDRIVE: testConnectorUrl(), HYPERDRIVE_ENTERPRISE: testEnterpriseConnectorUrl() },
        },
      }),
    ],
    test: {
      // Some tests loop over every table, role and company against a real Postgres;
      // on a slow laptop one can pass 5 s (the default), so allow 30 s.
      testTimeout: 30_000,
      globalSetup: ["./test/global-setup.ts"],
      setupFiles: ["./test/setup.ts"],
      // pg is CommonJS with relative require()s that the Workers test runtime can't
      // resolve on its own, so Vite pre-bundles it (a known issue of the plugin),
      // leaving Node's built-in modules to the runtime's Node.js compatibility.
      deps: { optimizer: { ssr: { enabled: true, include: ["pg"], rolldownOptions: { platform: "node" as const, external: [...builtinModules, /^node:/] } } } },
    },
  };
});
