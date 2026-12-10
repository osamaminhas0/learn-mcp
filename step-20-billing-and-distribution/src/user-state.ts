import { DurableObject } from "cloudflare:workers";
import { matchesArgs, type DeliveryError, type DeliveryResult, type EventArgs, type EventName, type EventOccurrence } from "./events";
import { tenantObjectName, type TenantContext } from "./tenant";
import { needsCostConfirmation, PLANS, type PlanId } from "./plans";

// UserState (step 11): ONE Durable Object per signed-in user per company, named
// "org:<orgId>:user:<userId>" by the step 7 helper from the VERIFIED tenant
// context, never from tool input. It holds small per-user state that must be
// strongly consistent: a draft order built over several messages, and a
// rate-limit window for write tools. Since step 15 it also holds the user's event
// subscriptions (webhooks) and which events each one already received.
//
// The /mcp handler stays stateless (createMcpHandler builds a fresh server per
// request). That is the difference from the old McpAgent pattern, where one
// Durable Object per MCP *session* held the whole server: here the state is keyed
// by WHO the user is, so it survives reconnecting, a new chat or another client,
// and the server itself keeps nothing between requests.
//
// A Durable Object runs one request at a time (its input gate), so each method
// below reads and writes its storage atomically: two simultaneous calls can never
// both see 19 hits and both pass the limit.

/** At most this many write-tool calls per user per company... */
export const RATE_LIMIT = 20;
/** Step 16: at most this many read-tool calls per user per company in the same window. */
export const READ_RATE_LIMIT = 120;
/** ...in any window this long (a sliding window, not a fixed minute). */
export const RATE_WINDOW_MS = 60_000;
/** A draft nobody has touched for this long is cleared by the alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/** A submit that started but never finished (the Worker crashed) unlocks after this. */
const SUBMIT_LOCK_MS = 60_000;

export const MAX_DRAFT_LINES = 20;
export const MAX_QUANTITY = 1000;

export interface DraftLine {
  product: string;
  quantity: number;
}

export interface Draft {
  customer_email: string | null;
  lines: DraftLine[];
  updated_at: string;
  /**
   * Audit fix D: the order this draft becomes, fixed at the FIRST submit and kept
   * until the draft is cleared or changed. order_ref is unique per company in
   * Neon, so it is the submit's idempotency key: a retry after a crash between
   * the commit and the clean-up finds the order it already saved instead of
   * placing a second one. Any change to the draft drops it (a new order).
   */
  pending?: PendingSubmit;
}

export interface PendingSubmit {
  order_ref: string;
  order_date: string;
}

export type RateResult = { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number };

export type DraftChange = { ok: true; draft: Draft } | { ok: false; message: string };

export type SubmitClaim = { ok: true; token: string; draft: Draft; pending: PendingSubmit } | { ok: false; message: string };

// Step 15: event subscriptions. One storage key per subscription ("sub:<id>"),
// in the object of the user who made it, so a subscription belongs to exactly one
// user in exactly one company, and it goes when they go (fan-out only asks the
// company's CURRENT members, see publishPending in src/events.ts).

/** At most this many webhook subscriptions per user per company. */
export const MAX_SUBSCRIPTIONS = 10;
/** How many recent event IDs each subscription remembers, to drop a second delivery. */
export const DELIVERED_MEMORY = 200;
/** A webhook that has failed for this long is switched off (deliveryStatus.active false). */
export const GIVE_UP_AFTER_MS = 15 * 60 * 1000;

export interface Subscription {
  id: string;
  name: EventName;
  arguments: EventArgs;
  url: string;
  /** "whsec_..." from the client, used to sign each POST. Never returned by any tool or method. */
  secret: string;
  created_at: number;
  /** When it expires unless renewed (events/subscribe again with the same key). */
  refresh_before: number;
  active: boolean;
  last_delivery_at: number | null;
  last_error: DeliveryError | null;
  failed_since: number | null;
  /** The newest event IDs it received, newest last: a second delivery of one of these is dropped. */
  delivered: string[];
  /** sales.threshold_reached: the last month sent, so a month is never announced twice. */
  last_threshold_month: string | null;
}

/** What the publisher needs to POST one event to one subscription. */
export interface DeliveryTarget {
  id: string;
  url: string;
  secret: string;
}

/** The extension's deliveryStatus: safe to show the client (no secret, no URL). */
export interface DeliveryStatus {
  active: boolean;
  lastDeliveryAt: string | null;
  lastError: DeliveryError | null;
  failedSince?: string;
}

export const deliveryStatusOf = (sub: Subscription): DeliveryStatus => ({
  active: sub.active,
  lastDeliveryAt: sub.last_delivery_at ? new Date(sub.last_delivery_at).toISOString() : null,
  lastError: sub.last_error,
  ...(sub.failed_since ? { failedSince: new Date(sub.failed_since).toISOString() } : {}),
});

const subKey = (id: string) => `sub:${id}`;

interface SubmitLock {
  token: string;
  until: number;
}

export class UserState extends DurableObject<Env> {
  /**
   * Records one tool call, if the window has room. Writes and reads have separate
   * windows (step 16 added reads), so a burst of reads never blocks a change.
   */
  async hit(now = Date.now(), kind: "read" | "write" = "write"): Promise<RateResult> {
    const key = kind === "write" ? "rate" : "rate:read";
    const limit = kind === "write" ? RATE_LIMIT : READ_RATE_LIMIT;
    const recent = ((await this.ctx.storage.get<number[]>(key)) ?? []).filter((t) => t > now - RATE_WINDOW_MS);
    if (recent.length >= limit) {
      await this.ctx.storage.put(key, recent);
      // The oldest hit in the window leaves it first; then one call fits again.
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + RATE_WINDOW_MS - now) / 1000)) };
    }
    recent.push(now);
    await this.ctx.storage.put(key, recent);
    return { allowed: true, remaining: limit - recent.length };
  }

  async getDraft(): Promise<Draft | null> {
    return (await this.ctx.storage.get<Draft>("draft")) ?? null;
  }

  /** Adds a line (or more of a product already in the draft) and/or sets the customer. */
  async addToDraft(change: { customer_email?: string; line?: DraftLine }, now = Date.now()): Promise<DraftChange> {
    if (await this.locked(now)) return { ok: false, message: "This draft is being submitted right now. Wait a moment, then call view_draft." };
    const draft: Draft = (await this.getDraft()) ?? { customer_email: null, lines: [], updated_at: "" };
    const lines = draft.lines.map((l) => ({ ...l }));
    if (change.line) {
      const key = change.line.product.trim().toLowerCase();
      const existing = lines.find((l) => l.product.toLowerCase() === key);
      if (existing) {
        if (existing.quantity + change.line.quantity > MAX_QUANTITY) {
          return { ok: false, message: `That would make ${existing.quantity + change.line.quantity} of "${existing.product}"; one line can hold at most ${MAX_QUANTITY}.` };
        }
        existing.quantity += change.line.quantity;
      } else {
        if (lines.length >= MAX_DRAFT_LINES) return { ok: false, message: `A draft holds at most ${MAX_DRAFT_LINES} products. Submit it or remove something first.` };
        lines.push({ product: change.line.product.trim(), quantity: change.line.quantity });
      }
    }
    const next: Draft = { customer_email: change.customer_email ?? draft.customer_email, lines, updated_at: new Date(now).toISOString() };
    await this.ctx.storage.put("draft", next);
    // Each change pushes the clean-up back by a day.
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return { ok: true, draft: next };
  }

  async clearDraft(): Promise<boolean> {
    const had = (await this.getDraft()) !== null;
    await this.ctx.storage.delete(["draft", "submit"]);
    await this.ctx.storage.deleteAlarm();
    return had;
  }

  /**
   * Claims the draft for one submit. A second submit_draft at the same moment
   * gets "already being submitted" instead of placing the same order twice.
   * `proposal` is the order reference and date to use if this draft has none yet;
   * a draft that was submitted before keeps its first one (audit fix D).
   */
  async claimSubmit(proposal: PendingSubmit, now = Date.now()): Promise<SubmitClaim> {
    if (await this.locked(now)) return { ok: false, message: "This draft is already being submitted. Wait a moment, then call view_draft." };
    const draft = await this.getDraft();
    if (!draft || draft.lines.length === 0) return { ok: false, message: "The draft is empty. Add products with add_to_draft first." };
    if (!draft.customer_email) return { ok: false, message: "The draft has no customer yet. Call add_to_draft with customer_email, then submit again." };
    const pending = draft.pending ?? proposal;
    // Stored BEFORE any order is written, so a retry always reuses the same key.
    if (!draft.pending) await this.ctx.storage.put<Draft>("draft", { ...draft, pending });
    const token = crypto.randomUUID();
    await this.ctx.storage.put<SubmitLock>("submit", { token, until: now + SUBMIT_LOCK_MS });
    return { ok: true, token, draft: { ...draft, pending }, pending };
  }

  /** The order is saved: only now is the draft cleared. */
  async finishSubmit(token: string): Promise<void> {
    const lock = await this.ctx.storage.get<SubmitLock>("submit");
    if (lock?.token !== token) return;
    await this.clearDraft();
  }

  /**
   * The order was NOT saved (or we can't tell): keep the draft, so the user can fix
   * it and try again. Its pending order reference is kept too, so if the save did
   * commit after all, the retry finds it. `forgetReference` drops it, only when the
   * reference turned out to belong to a different order.
   */
  async abandonSubmit(token: string, forgetReference = false): Promise<void> {
    const lock = await this.ctx.storage.get<SubmitLock>("submit");
    if (lock?.token !== token) return;
    await this.ctx.storage.delete("submit");
    if (forgetReference) {
      const draft = await this.getDraft();
      if (draft?.pending) {
        const { pending: _dropped, ...rest } = draft;
        await this.ctx.storage.put<Draft>("draft", rest);
      }
    }
  }

  /** Runs when the alarm fires, even if no request has arrived for a day. */
  async alarm(): Promise<void> {
    const draft = await this.getDraft();
    if (!draft) return;
    const idleUntil = Date.parse(draft.updated_at) + DRAFT_TTL_MS;
    if (Date.now() >= idleUntil) await this.clearDraft();
    else await this.ctx.storage.setAlarm(idleUntil); // touched since the alarm was set
  }

  // -------------------------------------------------------------------------
  // Step 15: event subscriptions.

  async getSubscription(id: string): Promise<Subscription | null> {
    return (await this.ctx.storage.get<Subscription>(subKey(id))) ?? null;
  }

  /**
   * Creates or renews a subscription (events/subscribe is an idempotent upsert).
   * Renewing keeps the delivered-event memory, so a renewal never causes a resend,
   * and switches a failed webhook back on.
   */
  async upsertSubscription(
    input: Pick<Subscription, "id" | "name" | "arguments" | "url" | "secret" | "refresh_before">,
    now = Date.now(),
  ): Promise<{ ok: true; created: boolean; status: DeliveryStatus } | { ok: false; message: string }> {
    const existing = await this.getSubscription(input.id);
    if (!existing) {
      const live = (await this.listSubscriptions(now)).length;
      if (live >= MAX_SUBSCRIPTIONS) return { ok: false, message: `You already have ${MAX_SUBSCRIPTIONS} event subscriptions in this company. Unsubscribe from one first.` };
    }
    const next: Subscription = existing
      ? { ...existing, secret: input.secret, refresh_before: input.refresh_before, active: true, failed_since: null, last_error: null }
      : { ...input, created_at: now, active: true, last_delivery_at: null, last_error: null, failed_since: null, delivered: [], last_threshold_month: null };
    await this.ctx.storage.put(subKey(input.id), next);
    return { ok: true, created: !existing, status: deliveryStatusOf(next) };
  }

  async removeSubscription(id: string): Promise<boolean> {
    return this.ctx.storage.delete(subKey(id));
  }

  /** The user's unexpired subscriptions. Expired ones are deleted as they are found. */
  async listSubscriptions(now = Date.now()): Promise<Subscription[]> {
    const all = await this.ctx.storage.list<Subscription>({ prefix: "sub:" });
    const live: Subscription[] = [];
    for (const [key, sub] of all) {
      if (sub.refresh_before <= now) await this.ctx.storage.delete(key);
      else live.push(sub);
    }
    return live;
  }

  /**
   * The subscriptions that should receive this event now: same event name, the
   * arguments match, active, and NOT already delivered. This is where a duplicate
   * (the queue redelivering a message, the relay racing the publisher) is dropped.
   */
  async targetsFor(event: EventOccurrence, now = Date.now()): Promise<DeliveryTarget[]> {
    return (await this.listSubscriptions(now))
      .filter((sub) => sub.active && sub.name === event.name && matchesArgs(sub.name, sub.arguments, event.data))
      .filter((sub) => !sub.delivered.includes(event.eventId))
      .filter((sub) => !(event.name === "sales.threshold_reached" && sub.last_threshold_month === event.data.month))
      .map((sub) => ({ id: sub.id, url: sub.url, secret: sub.secret }));
  }

  /** Records what happened when one event was POSTed to one subscription. */
  async recordDelivery(id: string, event: EventOccurrence, result: DeliveryResult, now = Date.now()): Promise<void> {
    const sub = await this.getSubscription(id);
    if (!sub) return;
    if (result.ok) {
      sub.delivered = [...sub.delivered.filter((e) => e !== event.eventId), event.eventId].slice(-DELIVERED_MEMORY);
      sub.last_delivery_at = now;
      sub.last_error = null;
      sub.failed_since = null;
      if (event.name === "sales.threshold_reached") sub.last_threshold_month = String(event.data.month);
    } else if (result.gone) {
      // 410 Gone (or an unusable secret): the receiver ended it, so it ends here too.
      await this.removeSubscription(id);
      return;
    } else {
      sub.last_error = result.error;
      sub.failed_since ??= now;
      // A permanent error, or failing for 15 minutes: switch it off until the client renews.
      if (!result.retryable || now - sub.failed_since >= GIVE_UP_AFTER_MS) sub.active = false;
    }
    await this.ctx.storage.put(subKey(id), sub);
  }

  private async locked(now: number): Promise<boolean> {
    const lock = await this.ctx.storage.get<SubmitLock>("submit");
    return !!lock && lock.until > now;
  }
}

/** The caller's own object. The name comes only from the verified tenant context. */
export function userStateFor(namespace: DurableObjectNamespace<UserState>, ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return namespace.get(namespace.idFromName(tenantObjectName(ctx)));
}

// ---------------------------------------------------------------------------
// Step 20: CompanyUsage, ONE Durable Object per COMPANY, named "org:<orgId>" by
// the step 7 helper (tenantObjectName with scope "company") from the verified
// tenant context, never from tool input. It holds the company's plan (a copy;
// Neon's billing_plan_changes is the source of truth) and this month's usage
// units, so every tool call is checked against both in ONE call to the object.
//
// Why a Durable Object: it runs one request at a time (its input gate), so
// spend() reads and writes the count atomically. Twenty calls at the same moment
// are counted one after another, and the 21st unit never fits into a limit of 20.
// KV could be a minute stale and a SELECT count(*) in Neon could race (book
// lesson 18.11). One company's usage lives only in that company's object, so it
// can never count against another company.

export interface UsageState {
  /** null until the Worker has loaded the plan from Neon once. */
  plan: PlanId | null;
  /** Stripe's time (ms) of the change that set this plan: an older change never overwrites it. */
  planAt: number;
  month: string;
  used: number;
}

export type SpendResult =
  | { status: "ok" | "over" | "confirm"; plan: PlanId; used: number; limit: number; month: string }
  | { status: "need_plan" };

export class CompanyUsage extends DurableObject<Env> {
  private async load(month: string): Promise<UsageState> {
    const state = (await this.ctx.storage.get<UsageState>("usage")) ?? { plan: null, planAt: 0, month, used: 0 };
    // A new calendar month starts from zero.
    if (state.month !== month) return { ...state, month, used: 0 };
    return state;
  }

  /**
   * Spends `units` if they fit. Nothing is spent when the answer is "over" (the
   * limit is reached) or "confirm" (a call this large needs the user's OK first;
   * call again with confirmed true once they gave it).
   */
  async spend(units: number, month: string, confirmed = false): Promise<SpendResult> {
    const state = await this.load(month);
    if (!state.plan) return { status: "need_plan" };
    const limit = PLANS[state.plan].monthlyUnits;
    const answer = (status: "ok" | "over" | "confirm", used: number) => ({ status, plan: state.plan as PlanId, used, limit, month });
    if (units > 0 && !confirmed && needsCostConfirmation(units, state.plan)) return answer("confirm", state.used);
    if (state.used + units > limit) {
      await this.ctx.storage.put("usage", state);
      return answer("over", state.used);
    }
    state.used += units;
    await this.ctx.storage.put("usage", state);
    return answer("ok", state.used);
  }

  /** Gives units back for a call that failed before doing its work (a validation error). */
  async refund(units: number, month: string): Promise<void> {
    const state = await this.load(month);
    if (state.month !== month || units <= 0) return;
    state.used = Math.max(0, state.used - units);
    await this.ctx.storage.put("usage", state);
  }

  /** Sets the plan copy, unless a NEWER change is already here (events can arrive out of order). */
  async setPlan(plan: PlanId, at: number, month: string): Promise<boolean> {
    const state = await this.load(month);
    if (state.plan && at < state.planAt) return false;
    await this.ctx.storage.put("usage", { ...state, plan, planAt: at });
    return true;
  }

  /** The plan and this month's usage, without spending. */
  async usage(month: string): Promise<UsageState> {
    return this.load(month);
  }
}

/** The caller's COMPANY object ("org:<orgId>"). The name comes only from the verified context or a verified envelope. */
export function companyUsageFor(namespace: DurableObjectNamespace<CompanyUsage>, ctx: Pick<TenantContext, "orgId">): DurableObjectStub<CompanyUsage> {
  return namespace.get(namespace.idFromName(tenantObjectName({ orgId: ctx.orgId, userId: "" }, { scope: "company" })));
}
