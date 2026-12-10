import { exports } from "cloudflare:workers";
import { env } from "cloudflare:workers";
import { expect } from "vitest";

// Test helpers that do what Claude or ChatGPT do: run the OAuth sign-in in a
// "browser" (a cookie jar), get an access token, then call /mcp with it.

export const BASE = "http://localhost:8803";
const REDIRECT_URI = "http://127.0.0.1:9999/callback";

/** A tiny browser: keeps cookies, never follows redirects, sends Origin on POSTs. */
export class Browser {
  private cookies = new Map<string, string>();

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    if (init.method === "POST") headers.set("origin", BASE);
    const response = await exports.default.fetch(new URL(path, BASE).toString(), { ...init, headers, redirect: "manual" });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const i = pair.indexOf("=");
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return response;
  }

  async postJson<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
    const response = await this.fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await response.json()) as T;
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data;
  }
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Registers a test MCP client (Dynamic Client Registration, the fallback path). */
async function registerClient(): Promise<string> {
  const response = await exports.default.fetch(`${BASE}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test MCP client",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}

export interface Connection {
  token: string;
  userId: string;
  orgId: string;
  email: string;
  browser: Browser;
}

/**
 * Connects like an AI app: authorize, sign up (or sign in), pick a company when
 * asked, consent, then swap the code for an access token bound to /mcp.
 */
export async function connect(options: {
  email: string;
  name?: string;
  signUp?: boolean;
  browser?: Browser;
  /** When the user belongs to several companies, which one to pick. */
  pickOrgId?: string;
  /** Step 16: the scopes to ask for. Defaults to everything a real client asks for. */
  scope?: string;
}): Promise<Connection> {
  const browser = options.browser ?? new Browser();
  const clientId = await registerClient();
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));

  const authorize = await browser.fetch(
    `/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: options.scope ?? "openid profile offline_access stockroom:read stockroom:write",
      state: "test-state",
      resource: `${BASE}/mcp`,
    })}`,
    { headers: { accept: "text/html" } },
  );
  let next: string =
    authorize.headers.get("location") ?? ((await authorize.json()) as { url: string }).url;

  // Walk the pages Better Auth sends us to, as a person would.
  for (let step = 0; step < 6; step++) {
    const url = new URL(next, BASE);
    if (url.origin + url.pathname === REDIRECT_URI) break;
    const oauthQuery = url.search.slice(1);
    let data: { url?: string };
    if (url.pathname === "/sign-in") {
      const password = "correct-horse-battery";
      data = options.signUp
        ? await browser.postJson("/api/auth/sign-up/email", { name: options.name ?? "Test", email: options.email, password, oauth_query: oauthQuery })
        : await browser.postJson("/api/auth/sign-in/email", { email: options.email, password, oauth_query: oauthQuery });
    } else if (url.pathname === "/select-company") {
      expect(options.pickOrgId, "asked to choose a company").toBeTruthy();
      await browser.postJson("/api/auth/organization/set-active", { organizationId: options.pickOrgId, oauth_query: oauthQuery });
      data = await browser.postJson("/api/auth/oauth2/continue", { postLogin: true, oauth_query: oauthQuery });
    } else if (url.pathname === "/consent") {
      data = await browser.postJson("/api/auth/oauth2/consent", { accept: true, oauth_query: oauthQuery });
    } else {
      throw new Error(`Unexpected page in the sign-in flow: ${url.pathname}`);
    }
    expect(data.url, JSON.stringify(data)).toBeTruthy();
    next = data.url!;
  }

  const code = new URL(next).searchParams.get("code");
  expect(code).toBeTruthy();
  const tokenResponse = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    }),
  });
  expect(tokenResponse.status).toBe(200);
  const { access_token } = (await tokenResponse.json()) as { access_token: string };
  const claims = JSON.parse(atob(access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { sub: string; org_id: string };
  return { token: access_token, userId: claims.sub, orgId: claims.org_id, email: options.email, browser };
}

type RpcReply = { id: number; result?: any; error?: { code: number; message: string; data?: unknown } }; // eslint-disable-line @typescript-eslint/no-explicit-any -- test replies vary by method

const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

/** Step 16: what a client that supports form-mode elicitation declares on each request. */
const ELICIT_META = { ...META, "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } };

/** Step 14: what a client that supports the MCP Tasks extension declares on each request. */
const TASKS_META = { ...META, "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } } };

/** One raw POST to /mcp in the 2026-07-28 format. Returns the HTTP response. */
export function mcpRequest(token: string | null, method: string, params: Record<string, unknown> = {}, id = 1, options: { tasks?: boolean; elicitation?: boolean } = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    // Real clients always send Host; the MCP handler refuses requests without it.
    host: new URL(BASE).host,
  };
  if (typeof params.name === "string" && (method === "tools/call" || method === "prompts/get")) headers["mcp-name"] = params.name;
  if (method === "resources/read" && typeof params.uri === "string") headers["mcp-name"] = params.uri;
  // The Tasks extension: tasks/get, tasks/update and tasks/cancel name the task in Mcp-Name.
  if (method.startsWith("tasks/") && typeof params.taskId === "string") headers["mcp-name"] = params.taskId;
  if (token) headers.authorization = `Bearer ${token}`;
  return exports.default.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: options.tasks ? TASKS_META : options.elicitation ? ELICIT_META : META } }),
  });
}

/** One JSON-RPC call to /mcp as a signed-in user; expects HTTP 200. */
export async function rpc(token: string, method: string, params: Record<string, unknown> = {}, id = 1, options: { tasks?: boolean; elicitation?: boolean } = {}): Promise<RpcReply> {
  const response = await mcpRequest(token, method, params, id, options);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  const json = text.trimStart().startsWith("{")
    ? text
    : text.split("\n").find((line) => line.startsWith("data: "))!.slice("data: ".length);
  return JSON.parse(json) as RpcReply;
}

/** One tools/call, exactly as sent: a destructive tool answers it with a confirmation request. */
export const callToolOnce = (token: string, name: string, args: Record<string, unknown>, id = 1) =>
  rpc(token, "tools/call", { name, arguments: args }, id);

/**
 * A tools/call by a user who says yes (step 16). A destructive tool's first call
 * only asks for confirmation (the two-call fallback, for a client without
 * elicitation); this sends the second call with the confirmation_token, as a
 * model does after the user agrees. Every other tool answers the first call.
 * The refusals are tested with callToolOnce in test/security.test.ts.
 */
export async function callTool(token: string, name: string, args: Record<string, unknown>, id = 1): Promise<RpcReply> {
  const first = await callToolOnce(token, name, args, id);
  const asked = first.result?.structuredContent?.confirmation_required === true;
  if (!asked) return first;
  return callToolOnce(token, name, { ...args, confirmation_token: first.result.structuredContent.confirmation_token }, id);
}

/** A request from a client that declares the Tasks extension (step 14). */
export const taskRpc = (token: string, method: string, params: Record<string, unknown>) => rpc(token, method, params, 1, { tasks: true });

/** Direct D1 access for test setup: adding people to companies, changing roles. */
export const db = () => env.AUTH_DB;

let counter = 0;
/** A unique email per call, so tests never collide. */
export const uniqueEmail = (who: string) => `${who}-${Date.now()}-${counter++}@example.com`;
