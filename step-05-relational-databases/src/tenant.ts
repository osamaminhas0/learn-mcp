import type { AuthInfo } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { ORG_CLAIM } from "./auth-config";

// The ONE place that turns a verified access token into "who is calling, for
// which company, with which role". Tools never read the token themselves, and
// no tool takes a company or user ID as input.

export type Role = "admin" | "member";

export interface Identity {
  userId: string;
  /** The company chosen when the user connected, read from the signed token. */
  orgId: string;
  /** The user's CURRENT role in that company, looked up on every request. */
  role: Role;
}

export type IdentityResult = { ok: true; identity: Identity } | { ok: false; status: 403; message: string };

/**
 * Resolves the caller from claims that requireMcpAuth has ALREADY verified
 * (signature, issuer, audience, expiry). The company comes from the token; the
 * membership and role come from the database right now, so a user who was
 * removed or demoted loses access on their next call, not when the token expires.
 */
export async function resolveIdentity(db: D1Database, claims: JWTPayload): Promise<IdentityResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : null;
  const orgId = typeof claims[ORG_CLAIM] === "string" ? (claims[ORG_CLAIM] as string) : null;
  if (!userId || !orgId) {
    return { ok: false, status: 403, message: "This token names no user or company. Disconnect and connect the server again." };
  }

  const member = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!member) {
    return { ok: false, status: 403, message: "You are no longer a member of this company. Ask an admin, or connect again with another company." };
  }

  // Better Auth stores roles as a comma-separated list. "owner" counts as admin.
  const roles = member.role.split(",").map((r) => r.trim());
  const role: Role = roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
  return { ok: true, identity: { userId, orgId, role } };
}

/** Packs the identity into the SDK's AuthInfo, which reaches the per-request server factory. */
export function toAuthInfo(token: string, claims: JWTPayload, identity: Identity): AuthInfo {
  const scope = typeof claims.scope === "string" ? claims.scope : "";
  return {
    token,
    clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
    scopes: scope.split(" ").filter(Boolean),
    expiresAt: claims.exp,
    extra: { identity },
  };
}

/** Reads the identity back out inside the server factory. Throws if auth was skipped. */
export function identityFrom(authInfo: AuthInfo | undefined): Identity {
  const identity = authInfo?.extra?.identity as Identity | undefined;
  if (!identity) throw new Error("No identity: /mcp must be reached through requireMcpAuth.");
  return identity;
}

export interface CompanyMember {
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}

/** Everyone in ONE company. The company always comes from the caller's identity. */
export async function listCompanyMembers(db: D1Database, orgId: string): Promise<CompanyMember[]> {
  const { results } = await db
    .prepare(
      `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS createdAt
       FROM member m JOIN user u ON u.id = m.userId
       WHERE m.organizationId = ? ORDER BY m.createdAt LIMIT 200`,
    )
    .bind(orgId)
    .all<{ name: string; email: string; role: string; createdAt: string | number }>();
  return results.map((r) => ({
    name: r.name,
    email: r.email,
    role: /\b(admin|owner)\b/.test(r.role) ? "admin" : "member",
    // D1 stores Better Auth dates as text or epoch numbers; show ISO either way.
    joinedAt: new Date(typeof r.createdAt === "number" ? r.createdAt : String(r.createdAt)).toISOString(),
  }));
}
