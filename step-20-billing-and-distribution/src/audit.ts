import { env, waitUntil } from "cloudflare:workers";
import { z } from "zod";
import { errorCode, forTenant } from "./db";
import type { Outcome } from "./log";
import type { TenantContext } from "./tenant";

// The audit log (step 16): one append-only Neon row per tool call, in the
// caller's own company (db/migrations/0014_audit_log.sql). It holds who, which
// tool, when, the outcome and the duration. Never the arguments or the result,
// so no customer data, token or secret can end up in it.

type AuditCtx = Pick<TenantContext, "orgId" | "userId" | "requestId" | "tier" | "database">;

/** Writes the row after the response is sent, so auditing never slows a tool down. */
export function recordAudit(ctx: AuditCtx, tool: string, outcome: Outcome, ms: number): void {
  waitUntil(writeAudit(ctx, ctx.userId, tool, outcome, ms));
}

/** Also used directly by work with no person behind it, with a service identity as the actor. */
export async function writeAudit(ctx: Omit<AuditCtx, "userId">, actor: string, tool: string, outcome: Outcome, ms: number): Promise<void> {
  try {
    await forTenant(ctx, (db) =>
      db.query("INSERT INTO audit_log (org_id, actor, tool, outcome, duration_ms, request_id) VALUES ($1, $2, $3, $4, $5, $6)", [
        ctx.orgId,
        actor,
        tool,
        outcome,
        Math.max(0, Math.round(ms)),
        ctx.requestId,
      ]),
    );
  } catch (error) {
    // A lost audit row must never fail the call it describes; the log line still exists.
    console.error(JSON.stringify({ event: "audit_write_failed", org: ctx.orgId, requestId: ctx.requestId, error: errorCode(error) }));
  }
}

export const auditEntrySchema = z.object({
  at: z.string().describe("When the call happened, ISO 8601."),
  who: z.string().describe("The member's email, a service identity, or 'former member' for someone no longer in the company."),
  tool: z.string(),
  outcome: z.enum(["ok", "error", "forbidden", "rate_limited", "threw", "confirmation_asked", "over_limit"]),
  duration_ms: z.number().int(),
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;

/** The newest entries for ONE company, newest first, optionally only one tool's. */
export async function listAudit(ctx: Pick<TenantContext, "orgId" | "tier" | "database">, options: { limit: number; tool?: string }): Promise<AuditEntry[]> {
  const rows = await forTenant(
    ctx,
    async (db) =>
      (
        await db.query<{ at: Date; actor: string; tool: string; outcome: AuditEntry["outcome"]; duration_ms: number }>(
          `SELECT at, actor, tool, outcome, duration_ms FROM audit_log
           WHERE org_id = $1 AND ($2::text IS NULL OR tool = $2)
           ORDER BY at DESC, id DESC LIMIT $3`,
          [ctx.orgId, options.tool ?? null, options.limit],
        )
      ).rows,
    { readOnly: true },
  );
  // Actor IDs become emails, but only for people who are members of THIS company now.
  const { results } = await env.AUTH_DB.prepare(
    "SELECT u.id AS id, u.email AS email FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ?",
  )
    .bind(ctx.orgId)
    .all<{ id: string; email: string }>();
  const emails = new Map(results.map((r) => [r.id, r.email]));
  return rows.map((r) => ({
    at: new Date(r.at).toISOString(),
    who: r.actor.startsWith("service:") ? r.actor : (emails.get(r.actor) ?? "former member"),
    tool: r.tool,
    outcome: r.outcome,
    duration_ms: r.duration_ms,
  }));
}
