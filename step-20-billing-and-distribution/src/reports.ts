import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "./db";
import { parseEnvelope, roleFrom, type Placement, type TenantContext, type TenantEnvelope } from "./tenant";
import { planIdSchema, type PlanId } from "./plans";

// Sales reports (step 13, extended in step 14). The data side: what the
// Workflow's steps read and write in Neon, and how a tool or a task reads a
// report's state back.
//
// Every write here is keyed, append-only and safe to repeat (ON CONFLICT DO
// NOTHING), because a Workflow step may run more than once: Workflows retry a
// failed step, and a step whose result was not saved yet (the Worker was
// redeployed mid-step) runs again. A repeated step finds its row already there.

/** The Workflow event an admin's approval sends. Only letters, digits, - and _ are allowed in a type. */
export const APPROVAL_EVENT = "report-approval";
/** How long a finished report waits for an admin before it expires. */
export const APPROVAL_TIMEOUT = "7 days";

/**
 * Step 14: a report longer than this many months needs the starter's "yes"
 * before any data is read (the task goes to input_required). The Workflow waits
 * for this event, sent by tasks/update or confirm_report_size.
 */
export const CONFIRM_THRESHOLD = 12;
export const MAX_MONTHS = 24;
export const CONFIRM_EVENT = "report-size-confirmation";
/** How long a report waits for that answer before it is cancelled. */
export const CONFIRM_TIMEOUT = "1 day";

export const SAVE_STEP = "save report";
/** Written by approve_report, not by the Workflow: "an admin approved; the run is in its cool-off". */
export const APPROVED_STEP = "approval received";
export const PUBLISH_STEP = "publish";
/** One Workflow step per month, named by the month ("read month 2026-03"), so a resumed run finds its saved pages. */
export const monthStep = (month: string) => `read month ${month}`;
/** Months, then save, approval and publish: "step 5 of 15" for a yearly report. */
export const stepCount = (months: number) => months + 3;

function positionOf(step: string, months: number): number {
  if (step === SAVE_STEP) return months + 1;
  if (step === APPROVED_STEP) return months + 2;
  if (step === PUBLISH_STEP) return months + 3;
  return 0; // month steps pass their own position
}

/** At most this many products or customers per month page; past it the report says it is partial. */
const PAGE_LIMIT = 500;
const TOP = 10;

// ---------------------------------------------------------------------------
// The period a report covers: whole months, from `first` ("2025-07"), `count` long.

export interface Period {
  first: string; // "YYYY-MM"
  count: number;
}

const monthText = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-03.");
export const periodSchema = z.object({ first: monthText, count: z.number().int().min(1).max(MAX_MONTHS) });

/** The months of a period, in order: ["2025-07", "2025-08", ...]. */
export function monthsOf(period: Period): string[] {
  return Array.from({ length: period.count }, (_, i) => shiftMonth(period.first, i));
}

/** The number of months from `from` to `to`, both included (0 or less when `to` is earlier). */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return ty * 12 + tm - (fy * 12 + fm) + 1;
}

/** The month `by` months after (or before, when negative) `month`. */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** A calendar year as a period: what start_sales_report (step 13's tool) reports on. */
export const yearPeriod = (year: number): Period => ({ first: `${year}-01`, count: 12 });

/** What a Workflow run is started with. Untrusted when read back, so it is parsed. */
export interface ReportParams {
  envelope: TenantEnvelope;
  reportId: string;
  period: Period;
  /** Step 20: the plan the report started on. A downgrade since then stops the run. */
  plan?: PlanId;
}

const paramsSchema = z.object({ reportId: z.uuid(), period: periodSchema, plan: planIdSchema.optional() });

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
export async function recordReport(ctx: Ctx & Pick<TenantContext, "userId">, reportId: string, period: Period): Promise<void> {
  await forTenant(ctx, (db) =>
    db.query(
      "INSERT INTO sales_reports (org_id, report_id, started_by, year, first_month, month_count) VALUES ($1, $2, $3, $4, $5::date, $6)",
      [ctx.orgId, reportId, ctx.userId, Number(period.first.slice(0, 4)), `${period.first}-01`, period.count],
    ),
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
  /** True when a list hit PAGE_LIMIT, so the report's top lists may miss someone. */
  cut: boolean;
}

/** Records that a step finished. Keyed by (company, report, step), so a repeat does nothing. */
async function progress(db: Client, orgId: string, reportId: string, step: string, position: number) {
  await db.query("INSERT INTO report_progress (org_id, report_id, step, position) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [
    orgId, reportId, step, position,
  ]);
}

/** Thrown when a run names a report its company doesn't have (forged or mixed-up params). Not worth retrying. */
export class UnknownReport extends Error {}

/** Thrown by readMonth when the report was cancelled: the run must stop, not retry. */
export class ReportCancelled extends Error {}

/**
 * Audit fix E: a cancellation and the saved result are the two ways a report's
 * run can end, and Neon, not the Workflow, decides which one happened. Both
 * writers take this per-report lock for the rest of their transaction, then look
 * at what the other one wrote: whichever commits first wins, and the second sees
 * it and changes nothing. (A transaction-level advisory lock: it needs no UPDATE
 * right on sales_reports and is released at COMMIT or ROLLBACK.)
 */
async function lockReport(db: Client, orgId: string, reportId: string): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))", [orgId, reportId]);
}

/**
 * One page of the report: one month of the company's orders, already summed by
 * Postgres (so the step uses almost no CPU, which matters on the Workers Free
 * plan's 10 ms per step). Reading is idempotent; the progress row is keyed.
 * `index` is the month's place in the period, from 0.
 */
export async function readMonth(ctx: Ctx, reportId: string, period: Period, index: number): Promise<MonthPage> {
  const months = monthsOf({ first: period.first, count: period.count + 1 });
  const from = `${months[index]}-01`;
  const to = `${months[index + 1]}-01`;
  return forTenant(ctx, async (db) => {
    const report = await db.query("SELECT 1 FROM sales_reports WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    if (!report.rows[0]) throw new UnknownReport("This company has no report with that ID.");
    // A cancelled report reads nothing more, even if its run was not stopped.
    const cancelled = await db.query<{ reason: string }>("SELECT reason FROM report_cancellations WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    if (cancelled.rows[0]) throw new ReportCancelled(cancelled.rows[0].reason);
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
    await progress(db, ctx.orgId, reportId, monthStep(months[index]), index + 1);
    return {
      month: months[index],
      ...total.rows[0],
      products: products.rows.slice(0, PAGE_LIMIT),
      customers: customers.rows.slice(0, PAGE_LIMIT),
      cut: products.rows.length > PAGE_LIMIT || customers.rows.length > PAGE_LIMIT,
    };
  });
}

export const reportSummarySchema = z.object({
  from_month: z.string(),
  to_month: z.string(),
  months: z.number().int(),
  totals: z.object({ orders: z.number().int(), units: z.number().int(), revenue: z.number() }),
  by_month: z.array(z.object({ month: z.string(), orders: z.number().int(), units: z.number().int(), revenue: z.number() })),
  top_products: z.array(z.object({ name: z.string(), units: z.number().int(), revenue: z.number() })),
  top_customers: z.array(z.object({ name: z.string(), orders: z.number().int(), revenue: z.number() })),
  best_month: z.string().nullable(),
  partial: z.boolean().describe("True when a month had more than 500 products or customers, so the top lists may miss someone."),
});
export type ReportSummary = z.infer<typeof reportSummarySchema>;

const money = (n: number) => Math.round(n * 100) / 100;

/** Adds up the month pages. Pure and deterministic, so it can run outside a step. */
export function buildSummary(period: Period, pages: MonthPage[]): ReportSummary {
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
  const months = monthsOf(period);
  const byMonth = pages.map(({ month, orders, units, revenue }) => ({ month, orders, units, revenue: money(revenue) }));
  const best = byMonth.filter((m) => m.orders > 0).sort((a, b) => b.revenue - a.revenue)[0];
  return {
    from_month: months[0],
    to_month: months[months.length - 1],
    months: period.count,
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

/**
 * Saves the finished report, owned by the company. A repeat keeps the first copy.
 * Refused (saved: false) if the report was cancelled first: a cancelled task
 * never turns into a completed one, whether or not its run was stopped.
 */
export async function saveReport(ctx: Ctx, reportId: string, summary: ReportSummary): Promise<{ saved: true } | { saved: false; reason: string }> {
  return forTenant(ctx, async (db) => {
    await lockReport(db, ctx.orgId, reportId);
    const cancelled = await db.query<{ reason: string }>("SELECT reason FROM report_cancellations WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    if (cancelled.rows[0]) return { saved: false as const, reason: cancelled.rows[0].reason };
    await db.query("INSERT INTO report_results (org_id, report_id, summary) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [ctx.orgId, reportId, JSON.stringify(summary)]);
    await progress(db, ctx.orgId, reportId, SAVE_STEP, positionOf(SAVE_STEP, summary.months));
    return { saved: true as const };
  });
}

/** approve_report's note that the approval was sent (so the status can say "publishing"). Keyed, so twice is once. */
export async function recordApproval(ctx: Ctx, reportId: string, months: number): Promise<void> {
  await forTenant(ctx, (db) => progress(db, ctx.orgId, reportId, APPROVED_STEP, positionOf(APPROVED_STEP, months)));
}

export type Decision = "published" | "refused" | "expired";
export interface DecisionRow { decision: Decision; decided_by: string | null; reason: string | null }

/**
 * Records how the run ended. The primary key allows ONE decision per report, so a
 * repeated step returns the decision already stored instead of writing a second.
 */
export async function decide(ctx: Ctx, reportId: string, months: number, decision: Decision, decidedBy: string | null, reason: string | null): Promise<DecisionRow> {
  return forTenant(ctx, async (db) => {
    await db.query(
      "INSERT INTO report_decisions (org_id, report_id, decision, decided_by, reason) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
      [ctx.orgId, reportId, decision, decidedBy, reason],
    );
    if (decision === "published") await progress(db, ctx.orgId, reportId, PUBLISH_STEP, positionOf(PUBLISH_STEP, months));
    const stored = await db.query<DecisionRow>("SELECT decision, decided_by, reason FROM report_decisions WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    return stored.rows[0];
  });
}

/** The current role of one user in the envelope's company, read from D1 now (null: not a member). */
async function roleNow(authDb: D1Database, orgId: string, userId: string) {
  const row = await authDb.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?").bind(userId, orgId).first<{ role: string }>();
  return row ? roleFrom(row.role) : null;
}

/**
 * Authority at run time: may this report be published RIGHT NOW? Read from D1 at
 * the moment of publishing, never from the role the approver had when they
 * clicked approve, because they may have been demoted or removed while the run
 * waited, and the starter may have left the company.
 */
export async function publishAuthority(authDb: D1Database, envelope: TenantEnvelope, approverId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!(await roleNow(authDb, envelope.orgId, envelope.userId))) {
    return { ok: false, reason: "Not published: the user who started this report is no longer a member of the company." };
  }
  const approver = await roleNow(authDb, envelope.orgId, approverId);
  if (approver !== "admin") {
    return { ok: false, reason: approver ? "Not published: the approver is no longer an admin of the company." : "Not published: the approver is no longer a member of the company." };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Step 14: the size confirmation and cancellations.

export type Answer = "confirmed" | "declined";
export interface ConfirmationRow { answer: Answer; answered_by: string }
export interface CancellationRow { reason: string; cancelled_by: string | null }
/** cancelled: false when the report had already been saved, so it was NOT cancelled. */
export type CancelOutcome = (CancellationRow & { cancelled: true }) | { cancelled: false; reason: string; cancelled_by: null };

/** Records the starter's answer. One answer per report: a second call returns the first. */
export async function recordConfirmation(ctx: Ctx, reportId: string, answer: Answer, userId: string): Promise<ConfirmationRow> {
  return forTenant(ctx, async (db) => {
    await db.query(
      "INSERT INTO report_confirmations (org_id, report_id, answer, answered_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
      [ctx.orgId, reportId, answer, userId],
    );
    const stored = await db.query<ConfirmationRow>("SELECT answer, answered_by FROM report_confirmations WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    return stored.rows[0];
  });
}

/**
 * Records why a report stopped early. The first reason is kept; a repeat returns
 * it. Refused (cancelled: false) if the result was saved first: the save won.
 */
export async function cancelReport(ctx: Ctx, reportId: string, reason: string, cancelledBy: string | null): Promise<CancelOutcome> {
  return forTenant(ctx, async (db) => {
    await lockReport(db, ctx.orgId, reportId);
    const already = await db.query<CancellationRow>("SELECT reason, cancelled_by FROM report_cancellations WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    if (already.rows[0]) return { ...already.rows[0], cancelled: true as const };
    const saved = await db.query("SELECT 1 FROM report_results WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    if (saved.rows[0]) return { cancelled: false as const, reason: "The report had already been saved, so it was not cancelled.", cancelled_by: null };
    await db.query(
      "INSERT INTO report_cancellations (org_id, report_id, reason, cancelled_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
      [ctx.orgId, reportId, reason.slice(0, 300), cancelledBy],
    );
    const stored = await db.query<CancellationRow>("SELECT reason, cancelled_by FROM report_cancellations WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    return { ...stored.rows[0], cancelled: true as const };
  });
}

/** Has the starter answered yet? Read by the Workflow before it waits, so an early answer is never missed. */
export async function hasAnswer(ctx: Ctx, reportId: string): Promise<boolean> {
  return forTenant(ctx, async (db) => {
    const row = await db.query("SELECT 1 FROM report_confirmations WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    return row.rows.length > 0;
  }, { readOnly: true });
}

/**
 * Authority at run time for the size confirmation, checked by the Workflow when
 * the answer arrives: the answer is read from Neon (never trusted from the event
 * payload), it must be a "yes" from the user who started the report, and that
 * user must STILL be a member of the company (D1, read now). Anything else
 * cancels the report with a clear reason, before a single month is read.
 */
export async function confirmationAuthority(
  authDb: D1Database,
  ctx: Ctx,
  envelope: TenantEnvelope,
  reportId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const answer = await forTenant(ctx, async (db) => {
    const row = await db.query<ConfirmationRow>("SELECT answer, answered_by FROM report_confirmations WHERE org_id = $1 AND report_id = $2", [ctx.orgId, reportId]);
    return row.rows[0] ?? null;
  }, { readOnly: true });
  let reason: string | null = null;
  if (!answer) reason = "Cancelled: the report was woken without a recorded answer.";
  else if (answer.answered_by !== envelope.userId) reason = "Cancelled: the answer did not come from the user who started the report.";
  else if (answer.answer !== "confirmed") reason = "Cancelled: the user who started the report declined to run it.";
  else if (!(await roleNow(authDb, envelope.orgId, envelope.userId))) {
    reason = "Cancelled: the user who started this report is no longer a member of the company, so it was not run.";
  }
  if (!reason) return { ok: true };
  const stored = await cancelReport(ctx, reportId, reason, null);
  return { ok: false, reason: stored.reason };
}

// ---------------------------------------------------------------------------
// Reading a report back (tools and tasks/get).

export interface ReportRecord {
  report_id: string;
  period: Period;
  started_by: string;
  started_at: string;
  updated_at: string;
  last_step: string | null;
  steps_done: number;
  summary: ReportSummary | null;
  decision: DecisionRow | null;
  confirmation: ConfirmationRow | null;
  cancellation: CancellationRow | null;
}

/** One report of the caller's company, or null. The company check that guards every tool and task method. */
export async function findReport(ctx: Ctx, reportId: string): Promise<ReportRecord | null> {
  return forTenant(ctx, async (db) => {
    const head = await db.query<{ first: string; count: number; started_by: string; created_at: Date }>(
      `SELECT to_char(coalesce(first_month, make_date(year, 1, 1)), 'YYYY-MM') AS first, coalesce(month_count, 12) AS count, started_by, created_at
         FROM sales_reports WHERE org_id = $1 AND report_id = $2`,
      [ctx.orgId, reportId],
    );
    if (!head.rows[0]) return null;
    const key = [ctx.orgId, reportId];
    // Each statement sees what was committed when IT starts, and the Workflow
    // commits concurrently. So the later writes (how it ended, then the result)
    // are read first and the progress last: the step count never lags the state.
    const cancel = await db.query<CancellationRow & { at: Date }>("SELECT reason, cancelled_by, cancelled_at AS at FROM report_cancellations WHERE org_id = $1 AND report_id = $2", key);
    const decision = await db.query<DecisionRow & { at: Date }>("SELECT decision, decided_by, reason, decided_at AS at FROM report_decisions WHERE org_id = $1 AND report_id = $2", key);
    const result = await db.query<{ summary: ReportSummary; at: Date }>("SELECT summary, saved_at AS at FROM report_results WHERE org_id = $1 AND report_id = $2", key);
    const answer = await db.query<ConfirmationRow & { at: Date }>("SELECT answer, answered_by, answered_at AS at FROM report_confirmations WHERE org_id = $1 AND report_id = $2", key);
    const steps = await db.query<{ step: string | null; n: number; at: Date | null }>(
      `SELECT (SELECT step FROM report_progress WHERE org_id = $1 AND report_id = $2 ORDER BY position DESC LIMIT 1) AS step,
              (SELECT count(*)::int FROM report_progress WHERE org_id = $1 AND report_id = $2) AS n,
              (SELECT max(done_at) FROM report_progress WHERE org_id = $1 AND report_id = $2) AS at`,
      key,
    );
    const times = [head.rows[0].created_at, cancel.rows[0]?.at, decision.rows[0]?.at, result.rows[0]?.at, answer.rows[0]?.at, steps.rows[0]?.at]
      .filter((t): t is Date => t instanceof Date)
      .map((t) => t.getTime());
    const c = cancel.rows[0];
    const d = decision.rows[0];
    const a = answer.rows[0];
    return {
      report_id: reportId,
      period: { first: head.rows[0].first, count: head.rows[0].count },
      started_by: head.rows[0].started_by,
      started_at: head.rows[0].created_at.toISOString(),
      updated_at: new Date(Math.max(...times)).toISOString(),
      last_step: steps.rows[0]?.step ?? null,
      steps_done: steps.rows[0]?.n ?? 0,
      summary: result.rows[0]?.summary ?? null,
      decision: d ? { decision: d.decision, decided_by: d.decided_by, reason: d.reason } : null,
      confirmation: a ? { answer: a.answer, answered_by: a.answered_by } : null,
      cancellation: c ? { reason: c.reason, cancelled_by: c.cancelled_by } : null,
    };
  }, { readOnly: true });
}

export const REPORT_STATES = [
  "waiting_for_confirmation",
  "running",
  "waiting_for_approval",
  "publishing",
  "published",
  "refused",
  "expired",
  "cancelled",
  "failed",
] as const;

export const reportStatusSchema = z.object({
  report_id: z.string(),
  from_month: z.string(),
  to_month: z.string(),
  months: z.number().int(),
  state: z.enum(REPORT_STATES),
  current_step: z.string().describe("What the run is doing or last finished, in words."),
  steps_done: z.number().int(),
  steps_total: z.number().int(),
  error: z.string().nullable(),
  reason: z.string().nullable().describe("Why a report was refused, expired or cancelled."),
  report: reportSummarySchema.nullable().describe("The finished report, once it is saved."),
});
export type ReportStatus = z.infer<typeof reportStatusSchema>;

/** Joins what Neon says (the source of truth for the report) with what the Workflow instance says (is it still running?). */
export function reportStatus(record: ReportRecord, instance: Pick<InstanceStatus, "status" | "error"> | null): ReportStatus {
  const months = monthsOf(record.period);
  const total = stepCount(record.period.count);
  const base = {
    report_id: record.report_id,
    from_month: months[0],
    to_month: months[months.length - 1],
    months: record.period.count,
    steps_done: record.steps_done,
    steps_total: total,
    report: record.summary,
    error: null,
    reason: null,
  };
  if (record.decision) {
    return {
      ...base,
      state: record.decision.decision,
      current_step: record.decision.decision === "published" ? "Published." : record.decision.decision === "refused" ? "Refused at the publish step." : "Expired: no admin approved it in time.",
      reason: record.decision.reason,
    };
  }
  // A cancellation only ends a report that was not saved yet; a saved report
  // keeps its result (the Tasks extension: a finished task stays finished).
  if (record.cancellation && !record.summary) {
    return { ...base, state: "cancelled", current_step: "Cancelled before it finished.", reason: record.cancellation.reason };
  }
  const status = instance?.status ?? "unknown";
  if (!record.summary && (status === "errored" || status === "terminated")) {
    return { ...base, state: "failed", current_step: `Stopped after: ${record.last_step ?? "nothing"}.`, error: instance?.error?.message?.slice(0, 300) ?? `The run was ${status}.` };
  }
  if (record.summary && record.last_step === APPROVED_STEP) {
    return { ...base, state: "publishing", current_step: "Approved. Publishing after a short cool-off, once the approver's admin role is re-checked." };
  }
  if (record.summary) {
    return { ...base, state: "waiting_for_approval", current_step: "Report saved. A company admin can publish it with approve_report." };
  }
  if (record.period.count > CONFIRM_THRESHOLD && !record.confirmation) {
    return {
      ...base,
      state: "waiting_for_confirmation",
      current_step: `Waiting for the user who started it to confirm a ${record.period.count}-month report (${base.from_month} to ${base.to_month}). Nothing has been read yet.`,
    };
  }
  const read = Math.min(record.steps_done, record.period.count);
  return {
    ...base,
    state: "running",
    current_step: record.last_step ? `Read ${read} of ${record.period.count} months (last: "${record.last_step}").` : "Starting.",
  };
}

/** Where the envelope's company lives, for a Workflow step (tenant router, cached). */
export type PlacementOf = (orgId: string) => Promise<Placement>;
