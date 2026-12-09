import { env } from "cloudflare:workers";
import { companyForStripeRef, forTenant, SHARED } from "./db";
import { isDowngrade, PLANS, usageMonth, type PaidPlanId, type PlanId } from "./plans";
import { createCheckoutSession, createPortalSession, planForPrice, type StripeEvent } from "./stripe";
import type { TenantContext } from "./tenant";
import { companyUsageFor, type SpendResult } from "./user-state";

// Step 20: the company's plan. Neon (the shared database's billing tables,
// migration 0015) is the source of truth; the company's CompanyUsage Durable
// Object holds a copy next to the usage count, so a tool call is checked with one
// call to the object. Only a verified Stripe webhook changes the plan, never a
// tool, a widget or the model.

/** Billing rows live in the SHARED database for every company (see 0015). */
const billingDb = (orgId: string) => ({ orgId, ...SHARED });

export interface CompanyPlan {
  plan: PlanId;
  /** Stripe's time (ms) of the change that set it; 0 for a company that never paid. */
  at: number;
  status: string;
  customer: string | null;
  subscription: string | null;
}

const FREE: CompanyPlan = { plan: "free", at: 0, status: "free", customer: null, subscription: null };

/** The company's plan right now, from Neon: the newest change by Stripe's event time. */
export async function currentPlan(orgId: string): Promise<CompanyPlan> {
  const rows = await forTenant(billingDb(orgId), async (db) => {
    const { rows } = await db.query<{ plan: PlanId; event_created: Date; status: string; stripe_customer: string | null; stripe_subscription: string | null }>(
      `SELECT plan, event_created, status, stripe_customer, stripe_subscription FROM billing_plan_changes
        WHERE org_id = $1 ORDER BY event_created DESC, id DESC LIMIT 1`,
      [orgId],
    );
    return rows;
  }, { readOnly: true });
  const row = rows[0];
  return row ? { plan: row.plan, at: row.event_created.getTime(), status: row.status, customer: row.stripe_customer, subscription: row.stripe_subscription } : FREE;
}

/** Copies the plan from Neon into the company's object (first use, or after a webhook). */
export async function syncUsagePlan(orgId: string): Promise<CompanyPlan> {
  const plan = await currentPlan(orgId);
  await companyUsageFor(env.COMPANY_USAGE, { orgId }).setPlan(plan.plan, plan.at, usageMonth());
  return plan;
}

/**
 * Spends this call's units in the company's object. The first call of a company
 * (or after the object was reset) loads the plan from Neon, then spends.
 */
export async function spendUnits(ctx: Pick<TenantContext, "orgId">, units: number, confirmed = false): Promise<Exclude<SpendResult, { status: "need_plan" }>> {
  const usage = companyUsageFor(env.COMPANY_USAGE, ctx);
  const month = usageMonth();
  let result = await usage.spend(units, month, confirmed);
  if (result.status === "need_plan") {
    await syncUsagePlan(ctx.orgId);
    result = await usage.spend(units, month, confirmed);
  }
  if (result.status === "need_plan") throw new Error("The company's plan could not be loaded.");
  return result;
}

export async function refundUnits(ctx: Pick<TenantContext, "orgId">, units: number): Promise<void> {
  if (units > 0) await companyUsageFor(env.COMPANY_USAGE, ctx).refund(units, usageMonth());
}

/** The plan and this month's usage, for get_my_plan. */
export async function planAndUsage(ctx: Pick<TenantContext, "orgId">): Promise<{ plan: CompanyPlan; used: number; month: string }> {
  const month = usageMonth();
  const usage = companyUsageFor(env.COMPANY_USAGE, ctx);
  // Read the plan from Neon (the truth) and refresh the copy, so the page never shows a stale plan.
  const plan = await syncUsagePlan(ctx.orgId);
  const state = await usage.usage(month);
  return { plan, used: state.used, month };
}

// ---------------------------------------------------------------------------
// Upgrades: always on Stripe's pages, outside the chat.

export type UpgradeLink =
  | { kind: "checkout"; url: string; expiresAt: string; plan: PaidPlanId }
  | { kind: "portal"; url: string; current: PlanId };

/**
 * A link for an ADMIN (the tool checks the role first). A company without a paid
 * plan gets a new Checkout session for that plan, recorded against the company
 * BEFORE the link is returned, so the webhook can find the company from the
 * session ID alone. A company that already pays gets Stripe's customer portal,
 * where it changes or cancels its plan on Stripe's own page.
 */
export async function upgradeLink(ctx: Pick<TenantContext, "orgId" | "userId">, plan: PaidPlanId, returnBase: string): Promise<UpgradeLink> {
  const current = await currentPlan(ctx.orgId);
  if (current.plan !== "free" && current.customer) {
    const portal = await createPortalSession(current.customer, returnBase);
    return { kind: "portal", url: portal.url, current: current.plan };
  }
  const session = await createCheckoutSession(plan, returnBase, current.customer);
  await forTenant(billingDb(ctx.orgId), (db) =>
    db.query("INSERT INTO billing_checkouts (session_id, org_id, plan, requested_by) VALUES ($1, $2, $3, $4)", [session.id, ctx.orgId, plan, ctx.userId]),
  );
  return { kind: "checkout", url: session.url, expiresAt: session.expiresAt, plan };
}

// ---------------------------------------------------------------------------
// Webhooks: a signature-verified Stripe event changes a plan at most once.

export type WebhookOutcome = "applied" | "stale" | "ignored" | "duplicate" | "unknown_company";

/** The plan a subscription event leaves the company on, or null when it says nothing about the plan. */
function planFromSubscription(event: Extract<StripeEvent, { kind: "subscription" }>): PlanId | null {
  if (event.type === "customer.subscription.deleted") return "free";
  if (["canceled", "unpaid", "incomplete_expired", "paused"].includes(event.status)) return "free";
  if (["active", "trialing", "past_due"].includes(event.status)) return planForPrice(event.price);
  return null; // incomplete: the first payment hasn't happened yet
}

/**
 * Applies one Stripe event, idempotently and in order:
 *  1. find the company from the Stripe ID WE recorded (never from the event's
 *     metadata or anything a client sent): a Checkout session's ID, or the
 *     subscription ID recorded when that session was paid;
 *  2. as that company, record the event ID first: a second delivery of the same
 *     event inserts nothing and changes nothing (the primary key);
 *  3. apply it only if it is not OLDER (Stripe's own time) than the change
 *     already applied, so a late event never undoes a newer one;
 *  4. refresh the company's usage object from Neon.
 */
export async function applyStripeEvent(event: Exclude<StripeEvent, { kind: "ignored" } | { kind: "live" }>): Promise<{ outcome: WebhookOutcome; orgId: string | null }> {
  const ref = event.kind === "checkout" ? event.sessionId : event.subscription;
  const orgId = await companyForStripeRef(ref);
  if (!orgId) return { outcome: "unknown_company", orgId: null };

  const created = new Date(event.created * 1000);
  const type = event.kind === "checkout" ? "checkout.session.completed" : event.type;

  const outcome = await forTenant(billingDb(orgId), async (db): Promise<WebhookOutcome> => {
    // What the event means for the plan, decided before anything is written.
    let plan: PlanId | null;
    if (event.kind === "checkout") {
      const { rows } = await db.query<{ plan: PaidPlanId }>("SELECT plan FROM billing_checkouts WHERE org_id = $1 AND session_id = $2", [orgId, event.sessionId]);
      plan = event.paid && rows[0] ? rows[0].plan : null;
    } else {
      plan = planFromSubscription(event);
    }
    const latest = await db.query<{ event_created: Date }>(
      "SELECT event_created FROM billing_plan_changes WHERE org_id = $1 ORDER BY event_created DESC, id DESC LIMIT 1",
      [orgId],
    );
    const newest = latest.rows[0]?.event_created.getTime() ?? 0;
    const result: "applied" | "stale" | "ignored" = plan === null ? "ignored" : created.getTime() < newest ? "stale" : "applied";

    // The idempotency guard. Two deliveries racing: the second waits on the
    // primary key until the first commits, then inserts nothing.
    const first = await db.query(
      "INSERT INTO billing_events (event_id, org_id, type, event_created, outcome) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (event_id) DO NOTHING RETURNING event_id",
      [event.eventId, orgId, type, created, result],
    );
    if (!first.rowCount) return "duplicate";

    if (result === "applied" && plan) {
      await db.query(
        `INSERT INTO billing_plan_changes (org_id, plan, status, stripe_subscription, stripe_customer, stripe_event_id, event_created)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [orgId, plan, event.kind === "checkout" ? "active" : event.status, event.subscription, event.customer, event.eventId, created],
      );
    }
    return result;
  });

  // Even for a duplicate: a first delivery may have committed and then failed to
  // reach the object, and Stripe's retry is what repairs that.
  await syncUsagePlan(orgId);
  return { outcome, orgId };
}

// ---------------------------------------------------------------------------
// Background work (imports, reports) re-checks the plan at run time.

/**
 * Is the company still on the plan this work was started on (or a better one)?
 * Read from Neon right now: a cancellation that arrived while the work waited in
 * a queue stops it at its next check, instead of letting it finish on a plan the
 * company no longer has.
 */
export async function planStillCovers(orgId: string, startedOn: PlanId | undefined): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!startedOn || startedOn === "free") return { ok: true };
  const now = await currentPlan(orgId);
  if (!isDowngrade(startedOn, now.plan)) return { ok: true };
  return { ok: false, reason: `Stopped: this work was started on the ${PLANS[startedOn].name} plan, and the company is now on ${PLANS[now.plan].name} (the subscription was cancelled or changed), so no more was done.` };
}
