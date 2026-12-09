import { env } from "cloudflare:workers";

// Step 18: which release is answering. Two names for one thing, on purpose:
//   RELEASE  the server's semantic version, bumped by hand with CHANGELOG.md (what
//            customers and the MCP server info see)
//   version  Cloudflare's ID of the uploaded Worker version (what `wrangler
//            deployments list`, `wrangler rollback` and the dashboard use)
// Every response carries both in X-Stockroom-Release, and every tool_call log line
// carries them too, so after a release (or a rollback) you can see in one header or
// one log filter which build served a request. See RELEASE.md.

/** The semantic version of this server. Bump it, and add a CHANGELOG.md entry, in every release. */
export const RELEASE = "1.2.0";

/** Cloudflare's version ID of the running Worker (or "local" if the binding is missing). */
export function workerVersion(): string {
  // The version_metadata binding (wrangler.jsonc); wrangler dev and the tests give a stand-in ID.
  return env.CF_VERSION_METADATA?.id || "local";
}

/** Adds the release header to a response (copying it first: a fetched Response's headers are read-only). */
export function withRelease(response: Response): Response {
  const copy = new Response(response.body, response);
  copy.headers.set("X-Stockroom-Release", `${RELEASE}; version=${workerVersion()}`);
  return copy;
}
