import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Creates Better Auth's tables in the empty test D1 (the same SQL we apply in production).
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
