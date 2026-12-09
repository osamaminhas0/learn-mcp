import { z } from "zod";

// Step 20: what Stockroom charges for, and how much each call uses.
//
// Book lesson 17.9: the value lives on the server, so the server meters it, and
// a plan's limit starts from what a call COSTS us to run (Workers requests,
// Neon compute, Workers AI embeddings, queue messages, Workflow steps), not from
// how many tools there are. One meter, "usage units", keeps that honest: most
// calls are 1 unit, and the calls that cost more use more (BILLING.md has the
// cost behind each number).
//
// This file is pure data and arithmetic: no I/O, so the tests can check every rule.

export const PLAN_IDS = ["free", "pro", "team"] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export const planIdSchema = z.enum(PLAN_IDS);

export interface Plan {
  id: PlanId;
  name: string;
  /** Usage units per calendar month (UTC), counted per COMPANY. */
  monthlyUnits: number;
  /** The list price in US dollars a month (Stripe test mode). */
  priceUsd: number;
  /** Order of the plans: a lower rank is a downgrade. */
  rank: number;
  blurb: string;
}

export const PLANS: Record<PlanId, Plan> = {
  free: { id: "free", name: "Free", monthlyUnits: 150, priceUsd: 0, rank: 0, blurb: "Try Stockroom: about 150 questions a month for one small team." },
  pro: { id: "pro", name: "Pro", monthlyUnits: 3000, priceUsd: 19, rank: 1, blurb: "A distributor's daily sales work: about 3,000 calls a month, reports and imports included." },
  team: { id: "team", name: "Team", monthlyUnits: 15000, priceUsd: 79, rank: 2, blurb: "Several sales staff, large imports and long reports: about 15,000 calls a month." },
};

/** Paid plans, the ones Stripe Checkout sells. */
export const PAID_PLANS = ["pro", "team"] as const satisfies readonly PlanId[];
export type PaidPlanId = (typeof PAID_PLANS)[number];

/**
 * Tools that never use units and still work when the limit is reached: a
 * company that hit its limit must be able to see why and to upgrade.
 */
export const UNMETERED_TOOLS: ReadonlySet<string> = new Set(["get_my_plan", "upgrade_plan"]);

/** Tools that call Workers AI (embeddings): 2 units. */
const AI_TOOLS = new Set(["search_sales_policy", "find_products", "add_policy_document"]);

/** A call that uses at least this share of the monthly limit asks the user first. */
export const CONFIRM_SHARE = 0.05;
/** ...but never for fewer units than this (a 2-unit search never asks). */
export const CONFIRM_MIN_UNITS = 5;

/** Rows per queue message in an import (src/imports.ts BATCH_SIZE); one unit per message. */
const IMPORT_ROWS_PER_UNIT = 25;

const monthOf = (text: unknown) => (typeof text === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(text) ? text : null);
function monthsInclusive(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

/**
 * How many units ONE call uses, from the tool and its (already validated)
 * arguments. A report reads one month per Workflow step, so it costs one unit
 * per month; an import costs one unit per queue message; the dashboard runs
 * several queries; searches embed with Workers AI.
 */
export function unitsFor(tool: string, args: Record<string, unknown> | undefined, now = new Date()): number {
  if (UNMETERED_TOOLS.has(tool)) return 0;
  const a = args ?? {};
  switch (tool) {
    case "generate_sales_report": {
      const thisMonth = now.toISOString().slice(0, 7);
      const to = monthOf(a.to_month) ?? thisMonth;
      const from = monthOf(a.from_month);
      const months = from ? monthsInclusive(from, to) : 12;
      return Math.max(1, Math.min(months, 36));
    }
    case "start_sales_report":
      return 12;
    case "bulk_import_orders": {
      const csv = typeof a.csv === "string" ? a.csv : "";
      const rows = Math.max(0, csv.split(/\r?\n/).filter((l) => l.trim()).length - 1);
      return 1 + Math.ceil(rows / IMPORT_ROWS_PER_UNIT);
    }
    case "show_sales_dashboard":
      return 2;
    default:
      return AI_TOOLS.has(tool) ? 2 : 1;
  }
}

/** Does a call of this size need the user's OK first, on this plan? */
export function needsCostConfirmation(units: number, plan: PlanId): boolean {
  return units >= Math.max(CONFIRM_MIN_UNITS, Math.ceil(PLANS[plan].monthlyUnits * CONFIRM_SHARE));
}

/** The calendar month (UTC) usage is counted in: "2026-12". */
export const usageMonth = (now = new Date()) => now.toISOString().slice(0, 7);

/** The first day of the next month (UTC), when usage starts again. */
export function resetDate(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
}

/** Has the company moved to a cheaper plan than the one some work started on? */
export const isDowngrade = (startedOn: PlanId, now: PlanId) => PLANS[now].rank < PLANS[startedOn].rank;
