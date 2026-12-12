import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { auth, MCP_RESOURCE } from "./auth";
import { OAUTH_SCOPES } from "./auth-config";
import { acceptInvitationPage, consentPage, selectCompanyPage, signInPage } from "./pages";
import { placementOf } from "./placement";
import { createServer } from "./server";
import { consumeDeadImports, consumeImports } from "./imports";
import { consumeDeadEvents, consumeEvents, relayOutbox } from "./events";
import { resolveTenant, tenantFrom, toAuthInfo } from "./tenant";
import { withRelease } from "./release";
import { billingCancelledPage, billingDonePage, pricingPage, privacyPage, stripeWebhook, termsPage } from "./billing-http";

// The Durable Object class must be exported from the Worker's main module.
export { UserState } from "./user-state";
// Step 20: the per-company usage counter (one object per company, "org:<orgId>").
export { CompanyUsage } from "./user-state";
// Step 13: the Workflow class, also exported from the main module (wrangler.jsonc "workflows").
export { SalesReportWorkflow } from "./report-workflow";

// Created ONCE, when the Worker starts. It holds no request data, only the recipe:
// "for each request, build a fresh server for THIS caller". The caller's identity
// arrives per request in ctx.authInfo, never through module scope.
// legacy: "reject" accepts only the 2026-07-28 protocol (no initialize, no sessions).
const mcpHandler = createMcpHandler((ctx) => createServer(mcpHandler.notify, tenantFrom(ctx.authInfo)), {
  route: "/mcp",
  legacy: "reject",
});

// requireMcpAuth checks the bearer token's signature, issuer, expiry and audience
// (it must be bound to OUR /mcp URL; a token issued for any other resource is
// refused, test/security.test.ts). The token is never passed on to another
// service: nothing below forwards the Authorization header, and outgoing calls
// (webhooks, Workers AI) use the server's own credentials. Without a valid token it answers 401 with a
// WWW-Authenticate header pointing at our protected-resource metadata, which is
// how Claude and ChatGPT discover where to sign the user in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    // The tenant context, once per request: company from the verified token,
    // membership and role from the database, tier from the tenants table (cached).
    const result = await resolveTenant({ authDb: env.AUTH_DB, placementOf }, claims);
    if (!result.ok) {
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: result.message } },
        { status: result.status },
      );
    }
    const token = request.headers.get("Authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
    return mcpHandler.fetch(request, { authInfo: toAuthInfo(token, claims, result.tenant) });
  },
  // Step 16: the 401 challenge names every scope to request, so a client asks for
  // stockroom:read and stockroom:write (and offline_access, for refresh) up front.
  { resource: MCP_RESOURCE, challengeScopes: OAUTH_SCOPES },
);

async function route(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/mcp") {
      // The 2026-07-28 transport uses POST only.
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
      return protectedMcp(request);
    }

    // Better Auth: sign-in, OAuth endpoints (/api/auth/oauth2/*), JWKS, and the
    // discovery documents under /.well-known/ that MCP clients read first.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    // Step 20: Stripe's webhook. Unauthenticated on purpose (Stripe has no user
    // token); the signature check in billing-http.ts is its authentication.
    if (pathname === "/billing/stripe-webhook") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
      return stripeWebhook(request);
    }

    // The pages a person sees while connecting the server.
    if (request.method === "GET") {
      if (pathname === "/sign-in") return signInPage(request);
      if (pathname === "/select-company") return selectCompanyPage(request);
      if (pathname === "/consent") return consentPage(request);
      if (pathname === "/accept-invitation") return acceptInvitationPage(request);
      // Step 20: Stripe Checkout's return pages and the public listing pages.
      if (pathname === "/billing/done") return billingDonePage();
      if (pathname === "/billing/cancelled") return billingCancelledPage();
      if (pathname === "/pricing") return pricingPage();
      if (pathname === "/privacy") return privacyPage();
      if (pathname === "/terms") return termsPage();
    }

    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
}

export default {
  // Step 18: every response says which release and which Worker version served it.
  async fetch(request): Promise<Response> {
    return withRelease(await route(request));
  },

  // Step 12: the queue consumers. One handler receives both queues' batches;
  // batch.queue says which. Neither trusts a message: each re-checks its tenant
  // envelope before touching data (src/imports.ts).
  // Step 15 adds the events queue and its dead-letter queue.
  async queue(batch): Promise<void> {
    if (batch.queue.endsWith("-events")) await consumeEvents(batch);
    else if (batch.queue.endsWith("-events-dlq")) consumeDeadEvents(batch);
    else if (batch.queue.endsWith("-dlq")) await consumeDeadImports(batch);
    else await consumeImports(batch);
  },

  // Step 15: the outbox relay, every six hours (wrangler.jsonc "triggers"). It runs
  // with no person behind it, as the service identity "service:event-relay", and
  // only publishes events that were already committed (src/events.ts).
  async scheduled(_controller, _env, ctx): Promise<void> {
    ctx.waitUntil(relayOutbox());
  },
} satisfies ExportedHandler<Env>;
