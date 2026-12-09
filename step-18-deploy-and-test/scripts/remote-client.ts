// A small MCP client for a DEPLOYED server, used by the scripts that test a real
// environment over HTTP: the eval script (scripts/evals.ts) and the staging
// isolation check (scripts/staging-check.ts). It signs in exactly as Claude and
// ChatGPT do (client registration, OAuth with PKCE, the sign-in and consent pages)
// and then sends 2026-07-28 MCP requests with the access token.
import { randomBytes } from "node:crypto";

const REDIRECT_URI = "http://127.0.0.1:9999/callback";
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "stockroom-scripts", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};
const b64url = (bytes: Uint8Array | ArrayBuffer) => Buffer.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes).toString("base64url");

export interface ToolReply {
  isError?: boolean;
  content: { type: string; text?: string }[];
  // The shape depends on the tool; each caller reads only the fields it checks.
  structuredContent?: Record<string, unknown>;
}

/** Signs a user in (or up) on one deployed server and calls its MCP endpoint. */
export class RemoteClient {
  readonly server: string;
  private cookies = new Map<string, string>();

  constructor(server: string) {
    this.server = server.replace(/\/$/, "");
  }

  private async browse(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    // Better Auth checks Origin on every POST (CSRF), as a browser would send it.
    if (init.method === "POST") headers.set("origin", this.server);
    const response = await fetch(new URL(path, this.server), { ...init, headers, redirect: "manual" });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const i = pair.indexOf("=");
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return response;
  }

  private async postJson(path: string, body: unknown) {
    const response = await this.browse(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, data: (await response.json().catch(() => ({}))) as { url?: string; client_id?: string } };
  }

  /**
   * Returns an access token for the user. `signUp` creates the account on the
   * sign-in page (a new user gets a company of their own, as an admin).
   */
  async signIn(user: { email: string; password: string; name: string; signUp: boolean }, clientName = "Stockroom script"): Promise<string> {
    const registered = await this.postJson("/api/auth/oauth2/register", {
      client_name: clientName,
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
    const clientId = registered.data.client_id;
    if (!clientId) throw new Error(`Client registration failed (HTTP ${registered.status}).`);
    const verifier = b64url(randomBytes(32));
    const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    const authorize = await this.browse(
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope: "openid profile offline_access stockroom:read stockroom:write",
        state: "script",
        resource: `${this.server}/mcp`,
      })}`,
      { headers: { accept: "text/html" } },
    );
    let next = authorize.headers.get("location") ?? ((await authorize.json()) as { url: string }).url;
    for (let step = 0; step < 6; step++) {
      const url = new URL(next, this.server);
      if (url.origin + url.pathname === REDIRECT_URI) break;
      const oauth_query = url.search.slice(1);
      let reply: { status: number; data: { url?: string } };
      if (url.pathname === "/sign-in") {
        reply = user.signUp
          ? await this.postJson("/api/auth/sign-up/email", { name: user.name, email: user.email, password: user.password, oauth_query })
          : await this.postJson("/api/auth/sign-in/email", { email: user.email, password: user.password, oauth_query });
      } else if (url.pathname === "/consent") {
        reply = await this.postJson("/api/auth/oauth2/consent", { accept: true, oauth_query });
      } else {
        throw new Error(`Unexpected sign-in page ${url.pathname}: the user should belong to exactly one company.`);
      }
      if (!reply.data.url) throw new Error(`Sign-in step ${url.pathname} failed (HTTP ${reply.status}).`);
      next = reply.data.url;
    }
    const code = new URL(next).searchParams.get("code");
    if (!code) throw new Error("The sign-in did not return an authorization code.");
    const token = await fetch(`${this.server}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: verifier, resource: `${this.server}/mcp` }),
    });
    if (!token.ok) throw new Error(`Token exchange failed (HTTP ${token.status}).`);
    return ((await token.json()) as { access_token: string }).access_token;
  }

  /** One raw POST to /mcp. Returns the HTTP status and the parsed JSON-RPC reply (if any). */
  async mcp(token: string | null, method: string, params: Record<string, unknown> = {}): Promise<{ status: number; body: { result?: Record<string, unknown>; error?: { message: string } } | null }> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
    };
    if (typeof params.name === "string" && method === "tools/call") headers["mcp-name"] = params.name;
    if (token) headers.authorization = `Bearer ${token}`;
    const response = await fetch(`${this.server}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
    });
    const text = await response.text();
    const json = text.trimStart().startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))?.slice(6);
    return { status: response.status, body: json ? JSON.parse(json) : null };
  }

  /** One tools/call. Throws on an HTTP or protocol error; a tool error comes back as isError. */
  async callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolReply> {
    const { status, body } = await this.mcp(token, "tools/call", { name, arguments: args });
    if (status !== 200 || !body?.result) throw new Error(`${name}: HTTP ${status} ${body?.error?.message ?? ""}`.trim());
    return body.result as unknown as ToolReply;
  }

  /** tools/call for a user who says yes: answers a confirmation request with its token (step 16). */
  async callToolConfirmed(token: string, name: string, args: Record<string, unknown>): Promise<ToolReply> {
    const first = await this.callTool(token, name, args);
    if (first.structuredContent?.confirmation_required !== true) return first;
    return this.callTool(token, name, { ...args, confirmation_token: first.structuredContent.confirmation_token });
  }
}

/**
 * A brand-new user on a server (in a company of their own), for checks that only
 * need to be signed in. Uses a reserved example domain, so no real mailbox is written to.
 */
export async function throwawayUser(server: string, label: string): Promise<{ client: RemoteClient; token: string; email: string; name: string }> {
  const run = randomBytes(4).toString("hex");
  const user = { email: `${label}-${run}@stockroom-checks.example`, password: randomBytes(18).toString("base64url"), name: `${label} ${run}`, signUp: true };
  const client = new RemoteClient(server);
  const token = await client.signIn(user, `Stockroom ${label}`);
  return { client, token, email: user.email, name: user.name };
}

/** The text of a tool reply, for "does it mention X" checks. */
export const replyText = (reply: ToolReply) => reply.content.map((c) => c.text ?? "").join("\n") + JSON.stringify(reply.structuredContent ?? {});
