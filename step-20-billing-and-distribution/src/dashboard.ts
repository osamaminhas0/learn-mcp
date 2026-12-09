import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "./db";
import { listOrders, salesSummary } from "./orders";
import { getCompanySettings } from "./settings";
import type { TenantContext } from "./tenant";
import type { Draft } from "./user-state";

// Step 19: the intent-driven sales dashboard (DASHBOARD.md). The model picks the
// panels from PANELS, from what the user asked; this module fills them for the
// caller's company, each from the store that owns the data:
//   Neon (one read-only forTenant transaction): totals, trend, rankings, recent
//     orders, imports, reports and the playbook target
//   KV-cached settings: the large-order threshold
//   the caller's UserState Durable Object: the draft order (passed in as getDraft)
// Nothing here takes a company or user: ctx is the verified tenant context, and
// every statement filters on org_id = $1 as well as row-level security.
// The server does the totalling, so the widget gets small, ready-to-draw numbers.

// ---------------------------------------------------------------------------
// The panel library. The descriptions are written for the model: each says
// which question the panel answers, so it can compose a screen from intent.
// ---------------------------------------------------------------------------

export const PANELS = {
  kpis: "Headline numbers for the period: revenue, orders, units and average order value, each with its change from the previous period and a sparkline. Use for 'how did we do', overviews and reviews.",
  revenue_trend: "Revenue over the period (by day for up to two months, else by month) against the previous period. Use for 'trend', 'growth', 'are sales going up', 'compare with last month'.",
  top_products: "The best-selling products by revenue, with each one's share. Clicking one shows its orders. Use for 'what sells', 'best products'.",
  top_customers: "The biggest customers by revenue, with each one's share. Clicking one shows their orders. Use for 'biggest customers', 'who buys most'.",
  cities: "Revenue by customer city, with each city's share. Use for 'where do we sell', 'which cities', regional questions.",
  recent_orders: "The latest orders in the period, newest first, with orders at or above the company's large-order threshold flagged. Use for 'latest orders', 'big orders', 'what came in today'.",
  target: "Progress to the company's monthly sales target (from its playbook) for the month the period ends in, with the pace for the month. Use for 'are we on track', 'target'.",
  draft_order: "The signed-in user's own draft order (not saved yet). Use when they ask about their draft or unfinished order.",
  imports: "The company's latest bulk CSV imports with rows done, failed and waiting. Use for 'did my import finish', 'imports'.",
  reports: "The company's latest sales report runs and their state (running, ready for approval, published, cancelled). Use for 'my reports', 'report status'.",
} as const;
export type PanelName = keyof typeof PANELS;
export const PANEL_NAMES = Object.keys(PANELS) as [PanelName, ...PanelName[]];

export const PERIOD_PRESETS = [
  "this_month",
  "last_month",
  "this_quarter",
  "last_quarter",
  "year_to_date",
  "last_year",
  "last_12_months",
  "all_time",
  "custom",
] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export const MAX_PANELS = 6;
const LIST_ROWS = 8;
const STATUS_ROWS = 5;
const MAX_TREND_POINTS = 36;
const DAILY_UP_TO_DAYS = 62;

// ---------------------------------------------------------------------------
// Periods. Dates are YYYY-MM-DD in UTC, and `to` is the day AFTER the last day,
// the convention every other tool on this server uses.
// ---------------------------------------------------------------------------

export interface Range {
  from: string;
  to: string;
}
export interface ResolvedPeriod extends Range {
  preset: PeriodPreset;
  label: string;
  /** The period being compared with, or null (all_time). */
  previous: (Range & { label: string }) | null;
  /** True when the period runs up to today, so its last days are still filling. */
  so_far: boolean;
}

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => iso(new Date(day(s).getTime() + n * 86_400_000));
const daysBetween = (a: string, b: string) => Math.round((day(b).getTime() - day(a).getTime()) / 86_400_000);
const monthStart = (y: number, m: number) => iso(new Date(Date.UTC(y, m, 1))); // m may be out of 0..11; Date.UTC rolls it over
const minDate = (a: string, b: string) => (a < b ? a : b);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "1 Oct 2026 to 31 Dec 2026", "Oct 2026", "2026": short labels for the header. */
function labelOf(range: Range): string {
  const a = day(range.from);
  const last = day(addDays(range.to, -1));
  const d = (x: Date) => `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]} ${x.getUTCFullYear()}`;
  const wholeMonths = a.getUTCDate() === 1 && day(range.to).getUTCDate() === 1;
  if (wholeMonths && a.getUTCMonth() === 0 && daysBetween(range.from, range.to) >= 365 && last.getUTCMonth() === 11 && a.getUTCFullYear() === last.getUTCFullYear()) return String(a.getUTCFullYear());
  if (wholeMonths && a.getUTCFullYear() === last.getUTCFullYear() && a.getUTCMonth() === last.getUTCMonth()) return `${MONTHS[a.getUTCMonth()]} ${a.getUTCFullYear()}`;
  if (wholeMonths) return `${MONTHS[a.getUTCMonth()]} ${a.getUTCFullYear()} to ${MONTHS[last.getUTCMonth()]} ${last.getUTCFullYear()}`;
  return range.from === iso(last) ? d(a) : `${d(a)} to ${d(last)}`;
}

/** Moves a range back by whole months, keeping its length but not past the end of the shifted unit. */
function shiftBack(range: Range, months: number): Range {
  const a = day(range.from);
  const from = monthStart(a.getUTCFullYear(), a.getUTCMonth() - months);
  // Same number of days, but never past where the original began: a 31-day stretch
  // of March shifted back to February stops at March 1.
  return { from, to: minDate(addDays(from, daysBetween(range.from, range.to)), range.from) };
}

/**
 * Turns a preset (or custom dates) into concrete dates, relative to `today` (UTC),
 * and picks the period to compare with: the same stretch of the previous month,
 * quarter or year for calendar presets ("1 to 9 December" against "1 to 9
 * November"), else the same number of days just before.
 */
export function resolvePeriod(
  preset: PeriodPreset,
  today: string,
  custom: { from?: string; to?: string } = {},
  dataRange: Range | null = null,
): ResolvedPeriod {
  const t = day(today);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  const tomorrow = addDays(today, 1);
  const q = Math.floor(m / 3) * 3;

  const calendar = (from: string, unitEnd: string, unitMonths: number, label?: string): ResolvedPeriod => {
    const to = minDate(unitEnd, tomorrow);
    const so_far = to === tomorrow && unitEnd > tomorrow;
    // A whole month, quarter or year is compared with the whole one before it (a
    // 30-day November with all 31 days of October); a period still running is
    // compared with the same days of the one before.
    const prev = so_far ? shiftBack({ from, to }, unitMonths) : { from: shiftBack({ from, to }, unitMonths).from, to: from };
    const range = { from, to };
    return {
      preset,
      ...range,
      label: (label ?? labelOf({ from, to: unitEnd })) + (so_far ? " (so far)" : ""),
      previous: { ...prev, label: labelOf(prev) },
      so_far,
    };
  };

  switch (preset) {
    case "this_month":
      return calendar(monthStart(y, m), monthStart(y, m + 1), 1);
    case "last_month":
      return calendar(monthStart(y, m - 1), monthStart(y, m), 1);
    case "this_quarter":
      return calendar(monthStart(y, q), monthStart(y, q + 3), 3, `Q${q / 3 + 1} ${y}`);
    case "last_quarter": {
      const from = monthStart(y, q - 3);
      const f = day(from);
      return calendar(from, monthStart(y, q), 3, `Q${f.getUTCMonth() / 3 + 1} ${f.getUTCFullYear()}`);
    }
    case "year_to_date":
      return calendar(monthStart(y, 0), monthStart(y + 1, 0), 12, `${y}`);
    case "last_year":
      return calendar(monthStart(y - 1, 0), monthStart(y, 0), 12, `${y - 1}`);
    case "last_12_months": {
      const range = { from: monthStart(y, m - 11), to: tomorrow };
      const prev = { from: monthStart(y, m - 23), to: monthStart(y, m - 11) };
      return { preset, ...range, label: "Last 12 months", previous: { ...prev, label: labelOf(prev) }, so_far: true };
    }
    case "all_time": {
      const range = dataRange ?? { from: today, to: tomorrow };
      return { preset, ...range, label: "All time", previous: null, so_far: false };
    }
    case "custom": {
      if (!custom.from || !custom.to) throw new RangeError("A custom period needs both from and to.");
      const range = { from: custom.from, to: custom.to };
      const length = daysBetween(range.from, range.to);
      const prev = { from: addDays(range.from, -length), to: range.from };
      return { preset, ...range, label: labelOf(range), previous: { ...prev, label: labelOf(prev) }, so_far: range.to > today };
    }
  }
}

// ---------------------------------------------------------------------------
// The result: one shape per panel, told apart by `kind`.
// ---------------------------------------------------------------------------

const totalsSchema = z.object({ orders: z.number().int(), units: z.number().int(), revenue: z.number(), avg_order: z.number() });
const rankRow = z.object({ name: z.string(), orders: z.number().int(), units: z.number().int(), revenue: z.number(), share: z.number().describe("Share of the period's revenue, 0 to 1.") });
const rankPanel = <K extends "top_products" | "top_customers" | "cities">(kind: K) =>
  z.object({ kind: z.literal(kind), rows: z.array(rankRow), total_revenue: z.number(), more: z.number().int().describe("How many more groups there are beyond these rows.") });

export const panelSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("kpis"),
    current: totalsSchema,
    previous: totalsSchema.nullable(),
    sparkline: z.array(z.number()).describe("Revenue per point of the trend, for a tiny line under each number."),
  }),
  z.object({
    kind: z.literal("revenue_trend"),
    granularity: z.enum(["day", "month"]),
    points: z.array(z.object({ label: z.string(), current: z.number(), previous: z.number().nullable() })),
  }),
  rankPanel("top_products"),
  rankPanel("top_customers"),
  rankPanel("cities"),
  z.object({
    kind: z.literal("recent_orders"),
    threshold: z.number().describe("Orders at or above this total count as large (company settings)."),
    orders: z.array(z.object({ order_ref: z.string(), order_date: z.string(), customer: z.string(), city: z.string(), lines: z.number().int(), units: z.number().int(), total: z.number(), large: z.boolean() })),
    matching: z.object({ orders: z.number().int(), revenue: z.number() }),
  }),
  z.object({
    kind: z.literal("target"),
    month: z.string().describe("YYYY-MM"),
    target: z.number().nullable().describe("The playbook's monthly target, or null when the company has none."),
    revenue: z.number(),
    percent: z.number().nullable(),
    days_elapsed: z.number().int(),
    days_in_month: z.number().int(),
    projected: z.number().describe("Revenue the month is on pace for (the revenue itself for a finished month)."),
  }),
  z.object({
    kind: z.literal("draft_order"),
    customer_email: z.string().nullable(),
    lines: z.array(z.object({ product: z.string(), quantity: z.number().int() })),
    updated_at: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("imports"),
    items: z.array(z.object({
      import_id: z.string(), started_at: z.string(), total: z.number().int(), done: z.number().int(),
      failed: z.number().int(), refused: z.number().int(), waiting: z.number().int(), state: z.enum(["running", "finished"]),
    })),
  }),
  z.object({
    kind: z.literal("reports"),
    items: z.array(z.object({
      report_id: z.string(), from_month: z.string(), to_month: z.string(), months: z.number().int(), started_at: z.string(),
      state: z.enum(["in_progress", "ready_for_approval", "published", "refused", "expired", "cancelled"]), steps_done: z.number().int(),
    })),
  }),
]);
export type Panel = z.infer<typeof panelSchema>;

export const dashboardSchema = z.object({
  title: z.string(),
  period: z.object({ preset: z.enum(PERIOD_PRESETS), from: z.string(), to: z.string(), label: z.string(), so_far: z.boolean() }),
  previous: z.object({ from: z.string(), to: z.string(), label: z.string() }).nullable(),
  data_range: z.object({ from: z.string(), to: z.string() }).nullable().describe("First order date and the day after the last one, so the user can jump to where data is."),
  currency: z.string(),
  panels: z.array(panelSchema),
  generated_at: z.string(),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

// ---------------------------------------------------------------------------
// The queries. Fixed SQL, parameters only, $1 always the caller's company.
// ---------------------------------------------------------------------------

const LINE_TOTAL = `i.quantity * i.unit_price`;
const IN_RANGE = `o.org_id = $1 AND o.order_date >= $2::date AND o.order_date < $3::date`;

async function totals(db: Client, orgId: string, r: Range): Promise<z.infer<typeof totalsSchema>> {
  const { rows } = await db.query<{ orders: number; units: number; revenue: number }>(
    `SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity), 0)::int AS units,
            coalesce(round(sum(${LINE_TOTAL}), 2), 0)::float8 AS revenue
       FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE ${IN_RANGE}`,
    [orgId, r.from, r.to],
  );
  const t = rows[0];
  return { ...t, avg_order: t.orders ? Math.round((t.revenue / t.orders) * 100) / 100 : 0 };
}

/** Revenue per day or month, every step present (zero when nothing sold), oldest first. */
async function series(db: Client, orgId: string, r: Range, unit: "day" | "month"): Promise<{ at: string; revenue: number }[]> {
  const { rows } = await db.query<{ at: string; revenue: number }>(
    `SELECT to_char(s.at, 'YYYY-MM-DD') AS at, coalesce(round(sum(${LINE_TOTAL}), 2), 0)::float8 AS revenue
       FROM generate_series(date_trunc($4, $2::date::timestamp), ($3::date - 1)::timestamp, ('1 ' || $4)::interval) AS s(at)
       LEFT JOIN orders o ON ${IN_RANGE} AND date_trunc($4, o.order_date::timestamp) = s.at
       LEFT JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      GROUP BY s.at ORDER BY s.at`,
    [orgId, r.from, r.to, unit],
  );
  return rows;
}

async function ranking(db: Client, orgId: string, by: "product" | "customer" | "city", r: Range, total: number) {
  if (by !== "city") {
    const s = await salesSummary(db, orgId, by, r, LIST_ROWS);
    return { rows: s.rows.map((x) => ({ name: x.group, orders: x.orders, units: x.units, revenue: x.revenue, share: total ? x.revenue / total : 0 })), more: Math.max(0, s.groups - s.rows.length) };
  }
  const { rows } = await db.query<{ name: string; orders: number; units: number; revenue: number; n: number }>(
    `SELECT cu.city AS name, count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units,
            round(sum(${LINE_TOTAL}), 2)::float8 AS revenue, count(*) OVER ()::int AS n
       FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
       JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      WHERE ${IN_RANGE}
      GROUP BY cu.city ORDER BY revenue DESC, cu.city LIMIT $4`,
    [orgId, r.from, r.to, LIST_ROWS],
  );
  return { rows: rows.map(({ n: _n, ...x }) => ({ ...x, share: total ? x.revenue / total : 0 })), more: Math.max(0, (rows[0]?.n ?? 0) - rows.length) };
}

async function dataRangeOf(db: Client, orgId: string): Promise<Range | null> {
  const { rows } = await db.query<{ first: string | null; last: string | null }>(
    `SELECT min(order_date)::text AS first, (max(order_date) + 1)::text AS last FROM orders WHERE org_id = $1`,
    [orgId],
  );
  return rows[0]?.first && rows[0].last ? { from: rows[0].first, to: rows[0].last } : null;
}

async function recentImports(db: Client, orgId: string) {
  const { rows } = await db.query<{ import_id: string; started_at: Date; total: number; done: number; failed: number; refused: number }>(
    `SELECT im.import_id::text, im.created_at AS started_at, im.total_rows AS total,
            count(*) FILTER (WHERE r.status = 'done')::int AS done,
            count(*) FILTER (WHERE r.status = 'failed')::int AS failed,
            count(*) FILTER (WHERE r.status = 'refused')::int AS refused
       FROM imports im
       LEFT JOIN import_rows r ON r.org_id = im.org_id AND r.import_id = im.import_id
      WHERE im.org_id = $1
      GROUP BY im.import_id, im.created_at, im.total_rows
      ORDER BY im.created_at DESC LIMIT $2`,
    [orgId, STATUS_ROWS],
  );
  return rows.map((x) => {
    const waiting = Math.max(0, x.total - x.done - x.failed - x.refused);
    return { ...x, started_at: x.started_at.toISOString(), waiting, state: waiting === 0 ? ("finished" as const) : ("running" as const) };
  });
}

/**
 * The latest report runs, with a state read from Neon alone (how it ended, or
 * whether its result is saved). "in_progress" covers running and waiting for a
 * size confirmation; get_report_status asks the Workflow for the exact state, and
 * the widget calls it when the user opens a report.
 */
type ReportState = "in_progress" | "ready_for_approval" | "published" | "refused" | "expired" | "cancelled";

async function recentReports(db: Client, orgId: string) {
  const { rows } = await db.query<{
    report_id: string; first: string; months: number; started_at: Date; decision: string | null;
    cancelled: boolean; declined: boolean; saved: boolean; steps_done: number;
  }>(
    `SELECT s.report_id::text, to_char(coalesce(s.first_month, make_date(s.year, 1, 1)), 'YYYY-MM') AS first,
            coalesce(s.month_count, 12) AS months, s.created_at AS started_at,
            (SELECT d.decision FROM report_decisions d WHERE d.org_id = s.org_id AND d.report_id = s.report_id) AS decision,
            EXISTS (SELECT 1 FROM report_cancellations c WHERE c.org_id = s.org_id AND c.report_id = s.report_id) AS cancelled,
            EXISTS (SELECT 1 FROM report_confirmations a WHERE a.org_id = s.org_id AND a.report_id = s.report_id AND a.answer = 'declined') AS declined,
            EXISTS (SELECT 1 FROM report_results x WHERE x.org_id = s.org_id AND x.report_id = s.report_id) AS saved,
            (SELECT count(*)::int FROM report_progress p WHERE p.org_id = s.org_id AND p.report_id = s.report_id) AS steps_done
       FROM sales_reports s WHERE s.org_id = $1
      ORDER BY s.created_at DESC LIMIT $2`,
    [orgId, STATUS_ROWS],
  );
  return rows.map((r) => {
    const a = day(`${r.first}-01`);
    const to = monthStart(a.getUTCFullYear(), a.getUTCMonth() + r.months - 1).slice(0, 7);
    const state: ReportState =
      r.decision === "published" || r.decision === "refused" || r.decision === "expired"
        ? r.decision
        : r.cancelled || r.declined
          ? "cancelled"
          : r.saved
            ? "ready_for_approval"
            : "in_progress";
    return { report_id: r.report_id, from_month: r.first, to_month: to, months: r.months, started_at: r.started_at.toISOString(), state, steps_done: r.steps_done };
  });
}

async function targetFor(db: Client, orgId: string, period: Range, today: string) {
  // The month the period ends in, but never a month after today.
  const lastDay = minDate(addDays(period.to, -1), today);
  const d = day(lastDay);
  const from = monthStart(d.getUTCFullYear(), d.getUTCMonth());
  const next = monthStart(d.getUTCFullYear(), d.getUTCMonth() + 1);
  const daysInMonth = daysBetween(from, next);
  const current = today >= from && today < next;
  const daysElapsed = current ? daysBetween(from, today) + 1 : daysInMonth;
  const { revenue } = await totals(db, orgId, { from, to: minDate(next, addDays(today, 1)) });
  const { rows } = await db.query<{ monthly_sales_target: string }>(
    `SELECT monthly_sales_target FROM company_playbook WHERE org_id = $1 ORDER BY version DESC LIMIT 1`,
    [orgId],
  );
  const target = rows[0] && Number(rows[0].monthly_sales_target) > 0 ? Number(rows[0].monthly_sales_target) : null;
  const projected = current ? Math.round((revenue / daysElapsed) * daysInMonth) : revenue;
  return { month: from.slice(0, 7), target, revenue, percent: target ? revenue / target : null, days_elapsed: daysElapsed, days_in_month: daysInMonth, projected };
}

// ---------------------------------------------------------------------------
// Putting it together
// ---------------------------------------------------------------------------

export interface DashboardRequest {
  preset: PeriodPreset;
  from?: string;
  to?: string;
  panels: PanelName[];
  title?: string;
  compare: boolean;
}

const pointLabel = (at: string, unit: "day" | "month") => {
  const d = day(at);
  return unit === "day" ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` : `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`;
};

export async function buildDashboard(
  ctx: Pick<TenantContext, "orgId" | "tier" | "database">,
  request: DashboardRequest,
  options: { today: string; getDraft: () => Promise<Draft | null> },
): Promise<Dashboard> {
  const wanted = new Set(request.panels);
  const { today } = options;

  // Settings are cached in KV and read outside the transaction (their own forTenant on a miss).
  const settings = await getCompanySettings(ctx);

  const fromNeon = await forTenant(ctx, async (db) => {
    const dataRange = await dataRangeOf(db, ctx.orgId);
    const period = resolvePeriod(request.preset, today, { from: request.from, to: request.to }, dataRange);
    const previous = request.compare ? period.previous : null;
    const unit: "day" | "month" = daysBetween(period.from, period.to) <= DAILY_UP_TO_DAYS ? "day" : "month";
    const out: Panel[] = [];

    const needTotals = wanted.has("kpis") || wanted.has("top_products") || wanted.has("top_customers") || wanted.has("cities");
    const current = needTotals ? await totals(db, ctx.orgId, period) : null;
    let trend: { at: string; revenue: number }[] = [];
    let before: { at: string; revenue: number }[] = [];
    if (wanted.has("kpis") || wanted.has("revenue_trend")) {
      trend = (await series(db, ctx.orgId, period, unit)).slice(-MAX_TREND_POINTS);
      if (previous && wanted.has("revenue_trend")) before = (await series(db, ctx.orgId, previous, unit)).slice(-MAX_TREND_POINTS);
    }

    for (const name of request.panels) {
      switch (name) {
        case "kpis":
          out.push({ kind: "kpis", current: current!, previous: previous ? await totals(db, ctx.orgId, previous) : null, sparkline: trend.map((p) => p.revenue) });
          break;
        case "revenue_trend":
          out.push({
            kind: "revenue_trend",
            granularity: unit,
            // Point i of this period sits against point i of the previous one ("day 3 against day 3").
            points: trend.map((p, i) => ({ label: pointLabel(p.at, unit), current: p.revenue, previous: previous ? (before[i]?.revenue ?? null) : null })),
          });
          break;
        case "top_products":
        case "top_customers":
        case "cities": {
          const by = name === "top_products" ? "product" : name === "top_customers" ? "customer" : "city";
          out.push({ kind: name, ...(await ranking(db, ctx.orgId, by, period, current!.revenue)), total_revenue: current!.revenue });
          break;
        }
        case "recent_orders": {
          const page = await listOrders(db, ctx.orgId, { from: period.from, to: period.to }, null, LIST_ROWS);
          out.push({ kind: "recent_orders", threshold: settings.sales_threshold, orders: page.orders.map((o) => ({ ...o, large: o.total >= settings.sales_threshold })), matching: page.matching });
          break;
        }
        case "target":
          out.push({ kind: "target", ...(await targetFor(db, ctx.orgId, period, today)) });
          break;
        case "imports":
          out.push({ kind: "imports", items: await recentImports(db, ctx.orgId) });
          break;
        case "reports":
          out.push({ kind: "reports", items: await recentReports(db, ctx.orgId) });
          break;
        case "draft_order":
          out.push({ kind: "draft_order", customer_email: null, lines: [], updated_at: null }); // filled below, outside the transaction
          break;
      }
    }
    return { period, previous, dataRange, panels: out };
  }, { readOnly: true });

  // The draft lives in the caller's own Durable Object, not in Neon.
  const panels = await Promise.all(
    fromNeon.panels.map(async (p) => {
      if (p.kind !== "draft_order") return p;
      const draft = await options.getDraft();
      return { kind: "draft_order" as const, customer_email: draft?.customer_email ?? null, lines: draft?.lines ?? [], updated_at: draft?.updated_at ?? null };
    }),
  );

  const { period, previous } = fromNeon;
  return {
    title: request.title?.trim() || `Sales: ${period.label}`,
    period: { preset: period.preset, from: period.from, to: period.to, label: period.label, so_far: period.so_far },
    previous: previous ? { from: previous.from, to: previous.to, label: previous.label } : null,
    data_range: fromNeon.dataRange,
    currency: settings.currency,
    panels,
    generated_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// The text the model reads: what is on the screen, in a few lines. Names that
// people typed go through `mark` (untrusted() in server.ts) so they read as data.
// ---------------------------------------------------------------------------

const pct = (a: number, b: number | null | undefined) => (b ? `${a >= b ? "+" : ""}${Math.round(((a - b) / b) * 100)}%` : "n/a");

export function dashboardText(d: Dashboard, mark: (v: unknown) => string): string {
  const money = (n: number) => `${Math.round(n).toLocaleString("en-US")} PKR`;
  const lines = [`Dashboard "${mark(d.title)}" for ${d.period.label} (${d.period.from} to before ${d.period.to})${d.previous ? `, compared with ${d.previous.label}` : ""}. Prices are in PKR.`];
  for (const p of d.panels) {
    switch (p.kind) {
      case "kpis":
        lines.push(`KPIs: revenue ${money(p.current.revenue)} (${pct(p.current.revenue, p.previous?.revenue)}), ${p.current.orders} orders (${pct(p.current.orders, p.previous?.orders)}), ${p.current.units} units, average order ${money(p.current.avg_order)}.`);
        break;
      case "revenue_trend": {
        const best = p.points.reduce((a, b) => (b.current > a.current ? b : a), p.points[0] ?? { label: "-", current: 0, previous: null });
        lines.push(`Revenue trend by ${p.granularity}: ${p.points.length} points, best ${best.label} at ${money(best.current)}.`);
        break;
      }
      case "top_products":
      case "top_customers":
      case "cities":
        lines.push(`${p.kind.replace("_", " ")}: ${p.rows.slice(0, 5).map((r) => `${mark(r.name)} ${money(r.revenue)} (${Math.round(r.share * 100)}%)`).join("; ") || "none"}${p.more ? `; ${p.more} more` : ""}.`);
        break;
      case "recent_orders":
        lines.push(`Recent orders: ${p.matching.orders} in the period worth ${money(p.matching.revenue)}; showing ${p.orders.length}, ${p.orders.filter((o) => o.large).length} large (at or above ${money(p.threshold)}): ${p.orders.slice(0, 5).map((o) => `${o.order_ref} ${mark(o.customer)} ${money(o.total)}`).join("; ") || "none"}.`);
        break;
      case "target":
        lines.push(p.target ? `Target ${p.month}: ${money(p.revenue)} of ${money(p.target)} (${Math.round((p.percent ?? 0) * 100)}%), day ${p.days_elapsed} of ${p.days_in_month}, on pace for ${money(p.projected)}.` : `Target ${p.month}: the company has no monthly target in its playbook; revenue so far ${money(p.revenue)}.`);
        break;
      case "draft_order":
        lines.push(p.lines.length || p.customer_email ? `Draft order (not saved): customer ${p.customer_email ?? "not set"}, ${p.lines.map((l) => `${l.quantity} x ${mark(l.product)}`).join(", ") || "no lines"}.` : "Draft order: empty.");
        break;
      case "imports":
        lines.push(`Imports: ${p.items.map((i) => `${i.import_id.slice(0, 8)} ${i.state}, ${i.done}/${i.total} done, ${i.failed} failed`).join("; ") || "none yet"}.`);
        break;
      case "reports":
        lines.push(`Reports: ${p.items.map((r) => `${r.from_month} to ${r.to_month} ${r.state}`).join("; ") || "none yet"}.`);
        break;
    }
  }
  if (d.data_range && (d.period.to <= d.data_range.from || d.period.from >= d.data_range.to)) {
    lines.push(`No orders fall in this period. Orders exist from ${d.data_range.from} to before ${d.data_range.to}.`);
  }
  lines.push("The user sees these panels as an interactive dashboard and can change the period, add or remove panels, and click a product or customer to see its orders.");
  return lines.join("\n");
}
