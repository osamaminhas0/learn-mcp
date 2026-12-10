import { env } from "cloudflare:workers";
import { createAuth, mcpResource } from "./auth-config";

// The real auth server for this Worker, built ONCE per Worker copy. It holds only
// configuration and bindings (the same for every request), never request data.
// BETTER_AUTH_SECRET is a secret: `wrangler secret put` in production, .dev.vars locally.

export const BASE_URL = env.BETTER_AUTH_URL;
export const MCP_RESOURCE = mcpResource(BASE_URL);

export const auth = createAuth({
  baseURL: BASE_URL,
  secret: env.BETTER_AUTH_SECRET,
  // Better Auth talks to D1 directly through its built-in D1 dialect.
  database: env.AUTH_DB,
});
