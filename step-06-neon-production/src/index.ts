import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { auth, MCP_RESOURCE } from "./auth";
import { consentPage, selectCompanyPage, signInPage } from "./pages";
import { createServer } from "./server";
import { identityFrom, resolveIdentity, toAuthInfo } from "./tenant";

// Created ONCE, when the Worker starts. It holds no request data, only the recipe:
// "for each request, build a fresh server for THIS caller". The caller's identity
// arrives per request in ctx.authInfo, never through module scope.
// legacy: "reject" accepts only the 2026-07-28 protocol (no initialize, no sessions).
const mcpHandler = createMcpHandler((ctx) => createServer(mcpHandler.notify, identityFrom(ctx.authInfo)), {
  route: "/mcp",
  legacy: "reject",
});

// requireMcpAuth checks the bearer token's signature, issuer, expiry and audience
// (it must be bound to OUR /mcp URL). Without a valid token it answers 401 with a
// WWW-Authenticate header pointing at our protected-resource metadata, which is
// how Claude and ChatGPT discover where to sign the user in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    // Company from the verified token, role from the database, on every request.
    const result = await resolveIdentity(env.AUTH_DB, claims);
    if (!result.ok) {
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: result.message } },
        { status: result.status },
      );
    }
    const token = request.headers.get("Authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
    return mcpHandler.fetch(request, { authInfo: toAuthInfo(token, claims, result.identity) });
  },
  { resource: MCP_RESOURCE },
);

export default {
  async fetch(request): Promise<Response> {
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

    // The pages a person sees while connecting the server.
    if (request.method === "GET") {
      if (pathname === "/sign-in") return signInPage(request);
      if (pathname === "/select-company") return selectCompanyPage(request);
      if (pathname === "/consent") return consentPage(request);
    }

    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
