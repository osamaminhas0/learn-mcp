import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

// UserState (step 11): ONE Durable Object per signed-in user per company, named
// "org:<orgId>:user:<userId>" by the step 7 helper from the VERIFIED tenant
// context, never from tool input. It holds small per-user state that must be
// strongly consistent: a draft order built over several messages, and a
// rate-limit window for write tools.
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

interface SubmitLock {
  token: string;
  until: number;
}

export class UserState extends DurableObject<Env> {
  /** Records one write-tool call, if the window has room. */
  async hit(now = Date.now()): Promise<RateResult> {
    const recent = ((await this.ctx.storage.get<number[]>("rate")) ?? []).filter((t) => t > now - RATE_WINDOW_MS);
    if (recent.length >= RATE_LIMIT) {
      await this.ctx.storage.put("rate", recent);
      // The oldest hit in the window leaves it first; then one call fits again.
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + RATE_WINDOW_MS - now) / 1000)) };
    }
    recent.push(now);
    await this.ctx.storage.put("rate", recent);
    return { allowed: true, remaining: RATE_LIMIT - recent.length };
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

  private async locked(now: number): Promise<boolean> {
    const lock = await this.ctx.storage.get<SubmitLock>("submit");
    return !!lock && lock.until > now;
  }
}

/** The caller's own object. The name comes only from the verified tenant context. */
export function userStateFor(namespace: DurableObjectNamespace<UserState>, ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return namespace.get(namespace.idFromName(tenantObjectName(ctx)));
}
