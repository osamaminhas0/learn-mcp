import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "./db";
import { parseEnvelope, roleFrom, type Placement, type TenantContext, type TenantEnvelope } from "./tenant";

// Yearly sales reports (step 13). The data side: what the Workflow's steps read
// and write in Neon, and how a tool reads a report's state back.
//
// Every write here is keyed, append-only and safe to repeat (ON CONFLICT DO
// NOTHING), because a Workflow step may run more than once: Workflows retry a
// failed step, and a step whose result was not saved yet (the Worker was
// redeployed mid-step) runs again. A repeated step finds its row already there.

/** The Workflow event an admin's approval sends. Only letters, digits, - and _ are allowed in a type. */
export const APPROVAL_EVENT = "report-approval";
/** How long a finished report waits for an admin before it expires. */
export const APPROVAL_TIMEOUT = "7 days";

/** The steps, in order, so get_report_status can say "step 5 of 15". */
export const MONTH_STEPS = Array.from({ length: 12 }, (_, i) => `read month ${String(i + 1).padStart(2, "0")}`);
export const SAVE_STEP = "save report";
/** Written by approve_report, not by the Workflow: "an admin approved; the run is in its cool-off". */
export const APPROVED_STEP = "approval received";
export const PUBLISH_STEP = "publish";
export const STEP_COUNT = MONTH_STEPS.length + 3;
const positionOf = (step: string) =>
  step === SAVE_STEP ? 13 : step === APPROVED_STEP ? 14 : step === PUBLISH_STEP ? 15 : MONTH_STEPS.indexOf(step) + 1;

/** At most this many products or customers per month page; past it the report says it is partial. */
const PAGE_LIMIT = 500;
const TOP = 10;

/** What a Workflow run is started with. Untrusted when read back, so it is parsed. */
export interface ReportParams {
  envelope: TenantEnvelope;
  reportId: string;
  year: number;
}

const paramsSchema = z.object({ reportId: z.uuid(), year: z.number().int().min(2000).max(2100) });

export function parseReportParams(value: unknown): ReportParams | null {
  const envelope = parseEnvelope((value as { envelope?: unknown } | null)?.envelope);
  const parsed = paramsSchema.safeParse(value);
  return envelope && parsed.success ? { envelope, ...parsed.data } : null;
}

/** The approval event's payload: who approved. The publish step re-checks that person. */
export const approvalSchema = z.object({ approverId: z.string().min(1).max(100), requestId: z.string().min(1).max(100) });
export type Approval = z.infer<typeof approvalSchema>;

// ---------------------------------------------------------------------------
// Starting a report (the tool, before the Workflow instance exists).

type Ctx = Pick<TenantContext, "orgId" | "tier" | "database">;

/** Records the report in the caller's company. Done BEFORE the instance is created, so a run never names a report that doesn't exist. */
export async function recordReport(ctx: Ctx & Pick<TenantContext, "userId">, reportId: string, year: number): Promise<void> {
  await forTenant(ctx, (db) =>
    db.query("INSERT INTO sales_reports (org_id, report_id, started_by, year) VALUES ($1, $2, $3, $4)", [ctx.orgId, reportId, ctx.userId, year]),
  );
}

// ---------------------------------------------------------------------------
// The Workflow's steps.

/**
 * One product or customer in a month. `id` is the customer's ID (audit fix F):
 * the stable identity totals are added up by, since two customers may share a
 * name and a customer may be renamed. Products are keyed by name (unique per
 * company). Saved step results from before the fix have no id and fall back to it.
 */
export interface Line { id?: number; name: string; orders: number; units: number; revenue: number }
export interface MonthPage {
  month: string; // "2026-03"
  orders: number;
  units: number;
  revenue: number;
  products: Line[];
  customers: Line[];
  /** True when a list hit PAGE_LIMIT, so the yearly top lists may miss someone. */
  cut: boolean;
}

/** Records that a step finished. Keyed by (company, report, step), so a repeat does nothing. */
async function progress(db: Client, orgId: string, reportId: string, step: string) {
  await db.query("INSERT INTO report_progress (org_id, report_id, step, position) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [
    orgId, reportId, step, positionOf(step),
  ]);
}

/** Thrown when a run names a report its company doesn't have (forged or mixed-up params). Not worth retrying. */
export class UnknownReport extends Error {}

/**
 * One page of the report: one month of the company's orders, already summed by
 * Postgres (so the step uses almost no CPU, which matters on the Workers Free
 * plan's 10 ms per step). Reading is idempotent; the progress row is keyed.
 */
export async function readMonth(ctx: Ctx, reportId: string, year: number, month: number): Promise<MonthPage> {
  const from = `${year}-${String(month).padStart(2, "0")}-01`;
  const to = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return forTenant(ctx, async (db) => {
    const report = await db.query("SELECT 1 FROM sales_reports WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    if (!report.rows[0]) throw new UnknownReport("This company has no report with that ID.");
    const range = [ctx.orgId, from, to];
    const JOIN = `FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id`;
    const WHERE = `WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date < $3::date`;
    const total = await db.query<{ orders: number; units: number; revenue: number }>(
      `SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity), 0)::int AS units,
              coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS revenue ${JOIN} ${WHERE}`,
      range,
    );
    const products = await db.query<Line>(
      `SELECT p.name, count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
         ${JOIN} JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id ${WHERE}
        GROUP BY p.name ORDER BY revenue DESC, p.name LIMIT ${PAGE_LIMIT + 1}`,
      range,
    );
    const customers = await db.query<Line>(
      `SELECT cu.customer_id AS id, cu.name, count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
         ${JOIN} JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id ${WHERE}
        GROUP BY cu.customer_id, cu.name ORDER BY revenue DESC, cu.name LIMIT ${PAGE_LIMIT + 1}`,
      range,
    );
    await progress(db, ctx.orgId, reportId, MONTH_STEPS[month - 1]);
    return {
      month: from.slice(0, 7),
      ...total.rows[0],
      products: products.rows.slice(0, PAGE_LIMIT),
      customers: customers.rows.slice(0, PAGE_LIMIT),
      cut: products.rows.length > PAGE_LIMIT || customers.rows.length > PAGE_LIMIT,
    };
  });
}

export const reportSummarySchema = z.object({
  year: z.number().int(),
  totals: z.object({ orders: z.number().int(), units: z.number().int(), revenue: z.number() }),
  by_month: z.array(z.object({ month: z.string(), orders: z.number().int(), units: z.number().int(), revenue: z.number() })),
  top_products: z.array(z.object({ name: z.string(), units: z.number().int(), revenue: z.number() })),
  top_customers: z.array(z.object({ name: z.string(), orders: z.number().int(), revenue: z.number() })),
  best_month: z.string().nullable(),
  partial: z.boolean().describe("True when a month had more than 500 products or customers, so the top lists may miss someone."),
});
export type ReportSummary = z.infer<typeof reportSummarySchema>;

const money = (n: number) => Math.round(n * 100) / 100;

/** Adds up the 12 pages. Pure and deterministic, so it can run outside a step. */
export function buildSummary(year: number, pages: MonthPage[]): ReportSummary {
  // Added up by the stable key: the customer ID when there is one, else the name.
  // Pages come in month order, so a renamed customer shows its newest name.
  const sum = (lines: Line[][]) => {
    const byKey = new Map<string, Line>();
    for (const line of lines.flat()) {
      const key = line.id !== undefined ? `id:${line.id}` : `name:${line.name}`;
      const seen = byKey.get(key) ?? { name: line.name, orders: 0, units: 0, revenue: 0 };
      byKey.set(key, { name: line.name, orders: seen.orders + line.orders, units: seen.units + line.units, revenue: seen.revenue + line.revenue });
    }
    return [...byKey.values()].sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name)).slice(0, TOP);
  };
  const byMonth = pages.map(({ month, orders, units, revenue }) => ({ month, orders, units, revenue: money(revenue) }));
  const best = byMonth.filter((m) => m.orders > 0).sort((a, b) => b.revenue - a.revenue)[0];
  return {
    year,
    totals: {
      orders: pages.reduce((n, p) => n + p.orders, 0),
      units: pages.reduce((n, p) => n + p.units, 0),
      revenue: money(pages.reduce((n, p) => n + p.revenue, 0)),
    },
    by_month: byMonth,
    top_products: sum(pages.map((p) => p.products)).map(({ name, units, revenue }) => ({ name, units, revenue: money(revenue) })),
    top_customers: sum(pages.map((p) => p.customers)).map(({ name, orders, revenue }) => ({ name, orders, revenue: money(revenue) })),
    best_month: best?.month ?? null,
    partial: pages.some((p) => p.cut),
  };
}

/** Saves the finished report, owned by the company. A repeat keeps the first copy. */
export async function saveReport(ctx: Ctx, reportId: string, summary: ReportSummary): Promise<{ saved: true }> {
  await forTenant(ctx, async (db) => {
    await db.query("INSERT INTO report_results (org_id, report_id, summary) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [ctx.orgId, reportId, JSON.stringify(summary)]);
    await progress(db, ctx.orgId, reportId, SAVE_STEP);
  });
  return { saved: true };
}

/** approve_report's note that the approval was sent (so the status can say "publishing"). Keyed, so twice is once. */
export async function recordApproval(ctx: Ctx, reportId: string): Promise<void> {
  await forTenant(ctx, (db) => progress(db, ctx.orgId, reportId, APPROVED_STEP));
}

export type Decision = "published" | "refused" | "expired";
export interface DecisionRow { decision: Decision; decided_by: string | null; reason: string | null }

/**
 * Records how the run ended. The primary key allows ONE decision per report, so a
 * repeated step returns the decision already stored instead of writing a second.
 */
export async function decide(ctx: Ctx, reportId: string, decision: Decision, decidedBy: string | null, reason: string | null): Promise<DecisionRow> {
  return forTenant(ctx, async (db) => {
    await db.query(
      "INSERT INTO report_decisions (org_id, report_id, decision, decided_by, reason) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
      [ctx.orgId, reportId, decision, decidedBy, reason],
    );
    if (decision === "published") await progress(db, ctx.orgId, reportId, PUBLISH_STEP);
    const stored = await db.query<DecisionRow>("SELECT decision, decided_by, reason FROM report_decisions WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    return stored.rows[0];
  });
}

/**
 * Authority at run time: may this report be published RIGHT NOW? Read from D1 at
 * the moment of publishing, never from the role the approver had when they
 * clicked approve, because they may have been demoted or removed while the run
 * waited, and the starter may have left the company.
 */
export async function publishAuthority(authDb: D1Database, envelope: TenantEnvelope, approverId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const roleOf = async (userId: string) => {
    const row = await authDb.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?").bind(userId, envelope.orgId).first<{ role: string }>();
    return row ? roleFrom(row.role) : null;
  };
  if (!(await roleOf(envelope.userId))) {
    return { ok: false, reason: "Not published: the user who started this report is no longer a member of the company." };
  }
  const approver = await roleOf(approverId);
  if (approver !== "admin") {
    return { ok: false, reason: approver ? "Not published: the approver is no longer an admin of the company." : "Not published: the approver is no longer a member of the company." };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Reading a report back (get_report_status, approve_report).

export interface ReportRecord {
  report_id: string;
  year: number;
  started_by: string;
  started_at: string;
  last_step: string | null;
  steps_done: number;
  summary: ReportSummary | null;
  decision: DecisionRow | null;
}

/** One report of the caller's company, or null. The company check that guards every tool. */
export async function findReport(ctx: Ctx, reportId: string): Promise<ReportRecord | null> {
  return forTenant(ctx, async (db) => {
    const head = await db.query<{ year: number; started_by: string; created_at: Date }>(
      "SELECT year, started_by, created_at FROM sales_reports WHERE org_id = $1 AND report_id = $2",
      [ctx.orgId, reportId],
    );
    if (!head.rows[0]) return null;
    // Each statement sees what was committed when IT starts, and the Workflow
    // commits concurrently. So the later writes (decision, then result) are read
    // first and the progress last: the step count never lags behind the state.
    const decision = await db.query<DecisionRow>("SELECT decision, decided_by, reason FROM report_decisions WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    const result = await db.query<{ summary: ReportSummary }>("SELECT summary FROM report_results WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    const steps = await db.query<{ step: string; n: number }>(
      `SELECT (SELECT step FROM report_progress WHERE org_id = $1 AND report_id = $2 ORDER BY position DESC LIMIT 1) AS step,
              (SELECT count(*)::int FROM report_progress WHERE org_id = $1 AND report_id = $2) AS n`,
      [ctx.orgId, reportId],
    );
    return {
      report_id: reportId,
      year: head.rows[0].year,
      started_by: head.rows[0].started_by,
      started_at: head.rows[0].created_at.toISOString(),
      last_step: steps.rows[0]?.step ?? null,
      steps_done: steps.rows[0]?.n ?? 0,
      summary: result.rows[0]?.summary ?? null,
      decision: decision.rows[0] ?? null,
    };
  }, { readOnly: true });
}

export const reportStatusSchema = z.object({
  report_id: z.string(),
  year: z.number().int(),
  state: z.enum(["running", "waiting_for_approval", "publishing", "published", "refused", "expired", "failed"]),
  current_step: z.string().describe("What the run is doing or last finished, in words."),
  steps_done: z.number().int(),
  steps_total: z.number().int(),
  error: z.string().nullable(),
  reason: z.string().nullable().describe("Why a report was refused or expired."),
  report: reportSummarySchema.nullable().describe("The finished report, once it is saved."),
});
export type ReportStatus = z.infer<typeof reportStatusSchema>;

/** Joins what Neon says (the source of truth for the report) with what the Workflow instance says (is it still running?). */
export function reportStatus(record: ReportRecord, instance: Pick<InstanceStatus, "status" | "error"> | null): ReportStatus {
  const base = { report_id: record.report_id, year: record.year, steps_done: record.steps_done, steps_total: STEP_COUNT, report: record.summary, error: null, reason: null };
  if (record.decision) {
    return {
      ...base,
      state: record.decision.decision,
      current_step: record.decision.decision === "published" ? "Published." : record.decision.decision === "refused" ? "Refused at the publish step." : "Expired: no admin approved it in time.",
      reason: record.decision.reason,
    };
  }
  const status = instance?.status ?? "unknown";
  if (status === "errored" || status === "terminated") {
    return { ...base, state: "failed", current_step: `Stopped after: ${record.last_step ?? "nothing"}.`, error: instance?.error?.message?.slice(0, 300) ?? `The run was ${status}.` };
  }
  if (record.summary && record.last_step === APPROVED_STEP) {
    return { ...base, state: "publishing", current_step: "Approved. Publishing after a short cool-off, once the approver's admin role is re-checked." };
  }
  if (record.summary) {
    return { ...base, state: "waiting_for_approval", current_step: "Report saved. Waiting for a company admin to call approve_report." };
  }
  return {
    ...base,
    state: "running",
    current_step: record.last_step ? `Finished "${record.last_step}" (${record.steps_done} of ${STEP_COUNT} steps).` : "Starting.",
  };
}

/** Where the envelope's company lives, for a Workflow step (tenant router, cached). */
export type PlacementOf = (orgId: string) => Promise<Placement>;
