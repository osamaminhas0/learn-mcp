import type { AuthInfo } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { ORG_CLAIM } from "./auth-config";

// The ONE place that turns a verified access token into the tenant context:
// "who is calling, for which company, with which role, on which tier". Tools
// never read the token themselves, and no tool takes a company or user ID as input.

export type Role = "admin" | "member";
export type Tier = "shared" | "dedicated";

/** Where a company's business data lives. Resolved by the tenant router (db.ts). */
export interface Placement {
  tier: Tier;
  /** The Hyperdrive binding for this company's database; checked against an allow-list in db.ts. */
  database: string;
}

export interface TenantContext extends Placement {
  /** The company chosen when the user connected, read from the signed token. */
  orgId: string;
  userId: string;
  /** The user's CURRENT role in that company, looked up on every request. */
  role: Role;
  /** One ID per MCP request, for logs and for the envelope of background work. */
  requestId: string;
  /** Step 16: the OAuth scopes the verified token carries (stockroom:read, stockroom:write, ...). */
  scopes: string[];
}

export type TenantResult = { ok: true; tenant: TenantContext } | { ok: false; status: 403; message: string };

/** What resolveTenant needs, passed in so tests can supply their own. */
export interface TenantSources {
  authDb: D1Database;
  /** Reads the company's tier (cached). Never called for a refused caller. */
  placementOf: (orgId: string) => Promise<Placement>;
  /** Defaults to crypto.randomUUID(). */
  newRequestId?: () => string;
}

/**
 * Resolves the tenant context from claims that requireMcpAuth has ALREADY verified
 * (signature, issuer, audience, expiry). The company comes from the token; the
 * membership and role come from the database right now, so a user who was removed
 * or demoted loses access on their next call, not when the token expires.
 */
export async function resolveTenant(sources: TenantSources, claims: JWTPayload): Promise<TenantResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : null;
  const orgId = typeof claims[ORG_CLAIM] === "string" ? (claims[ORG_CLAIM] as string) : null;
  if (!userId || !orgId) {
    return { ok: false, status: 403, message: "This token names no user or company. Disconnect and connect the server again." };
  }

  const member = await sources.authDb
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!member) {
    return { ok: false, status: 403, message: "You are no longer a member of this company. Ask an admin, or connect again with another company." };
  }

  const placement = await sources.placementOf(orgId);
  const requestId = (sources.newRequestId ?? (() => crypto.randomUUID()))();
  const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];
  return { ok: true, tenant: { orgId, userId, role: roleFrom(member.role), ...placement, requestId, scopes } };
}

/** Better Auth stores roles as a comma-separated list. "owner" counts as admin. */
export function roleFrom(stored: string): Role {
  const roles = stored.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

// ---------------------------------------------------------------------------
// Tenant-scoped names. Every KV key, Durable Object name, cache entry and log
// field starts with the company, so two companies can never share one. Later
// steps (Durable Objects, queues, Workflows, tasks, events) use these and never
// build a name by hand.

/** Only safe characters in a key part, so a part can never smuggle in ":org:<other>". */
const PART = /^[A-Za-z0-9_.-]{1,64}$/;

/** A Workers KV key for this company: tenantKey(ctx, "settings") -> "org:<orgId>:settings". */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (!ctx.orgId) throw new Error("tenantKey needs the caller's company.");
  if (!parts.length) throw new Error("tenantKey needs at least one part after the company.");
  for (const part of parts) {
    if (!PART.test(part)) throw new Error(`Bad key part ${JSON.stringify(part)}: use letters, digits, '.', '_' or '-'.`);
  }
  return ["org", ctx.orgId, ...parts].join(":");
}

/**
 * A Durable Object name. Per user by default ("org:<orgId>:user:<userId>"), or
 * company-wide with { scope: "company" } ("org:<orgId>"). Always from the verified
 * context, never from tool input.
 */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, options: { scope?: "user" | "company" } = {}): string {
  if (!ctx.orgId) throw new Error("tenantObjectName needs the caller's company.");
  if (options.scope === "company") return `org:${ctx.orgId}`;
  if (!ctx.userId) throw new Error("tenantObjectName needs the caller's user for a per-user object.");
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}

/**
 * What every queue message, Workflow run, task and event carries. The handler
 * re-checks the user's CURRENT membership and role before any consequential
 * action, because rights can change after the work was started.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

/** The envelope for work started by this request. */
export function envelopeFor(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

/** Reads an envelope from untrusted input (a queue message body). Returns null if it isn't one. */
export function parseEnvelope(value: unknown): TenantEnvelope | null {
  if (!value || typeof value !== "object") return null;
  const { orgId, userId, requestId } = value as Record<string, unknown>;
  if (typeof orgId !== "string" || !orgId || typeof userId !== "string" || !userId || typeof requestId !== "string" || !requestId) return null;
  return { orgId, userId, requestId };
}

// ---------------------------------------------------------------------------
// Carrying the context from the auth wrapper into the per-request MCP server.

/** Packs the tenant context into the SDK's AuthInfo, which reaches the server factory. */
export function toAuthInfo(token: string, claims: JWTPayload, tenant: TenantContext): AuthInfo {
  const scope = typeof claims.scope === "string" ? claims.scope : "";
  return {
    token,
    clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
    scopes: scope.split(" ").filter(Boolean),
    expiresAt: claims.exp,
    extra: { tenant },
  };
}

/** Reads the tenant context back out inside the server factory. Throws if auth was skipped. */
export function tenantFrom(authInfo: AuthInfo | undefined): TenantContext {
  const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
  if (!tenant) throw new Error("No tenant context: /mcp must be reached through requireMcpAuth.");
  return tenant;
}

// ---------------------------------------------------------------------------
// Company membership reads (D1). The company always comes from the context.

export interface CompanyMember {
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}

/** D1 stores Better Auth dates as text or epoch numbers; show ISO either way. */
const iso = (value: string | number) => new Date(typeof value === "number" ? value : String(value)).toISOString();

/** Everyone in ONE company. */
export async function listCompanyMembers(db: D1Database, orgId: string): Promise<CompanyMember[]> {
  const { results } = await db
    .prepare(
      `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS createdAt
       FROM member m JOIN user u ON u.id = m.userId
       WHERE m.organizationId = ? ORDER BY m.createdAt LIMIT 200`,
    )
    .bind(orgId)
    .all<{ name: string; email: string; role: string; createdAt: string | number }>();
  return results.map((r) => ({ name: r.name, email: r.email, role: roleFrom(r.role), joinedAt: iso(r.createdAt) }));
}

export interface MyCompany {
  name: string;
  role: Role;
  current: boolean;
}

/** The companies ONE user belongs to. Names only: no company IDs go to the model. */
export async function listMyCompanies(db: D1Database, ctx: Pick<TenantContext, "userId" | "orgId">): Promise<MyCompany[]> {
  const { results } = await db
    .prepare(
      `SELECT o.id AS id, o.name AS name, m.role AS role FROM member m JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ? ORDER BY m.createdAt LIMIT 50`,
    )
    .bind(ctx.userId)
    .all<{ id: string; name: string; role: string }>();
  return results.map((r) => ({ name: r.name, role: roleFrom(r.role), current: r.id === ctx.orgId }));
}
