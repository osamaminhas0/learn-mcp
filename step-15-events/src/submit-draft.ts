import { errorCode, forTenant, ToolProblem } from "./db";
import { publishAfterCommit } from "./events";
import { createOrder, findOrderByRef, newOrderRef, type CreatedOrder } from "./orders";
import { envelopeFor, type TenantContext } from "./tenant";
import type { PendingSubmit, UserState } from "./user-state";

// submit_draft's work (step 11), outside server.ts so a test can stop it at the
// worst moment: right after the order committed in Neon and before the draft was
// cleared in the user's Durable Object.
//
// Audit fix D: those are two systems, so no single transaction covers both. The
// draft therefore carries its order's reference from the FIRST submit on
// (UserState.claimSubmit), and Neon's UNIQUE (org_id, order_ref) makes that
// reference the idempotency key: the transaction first looks the reference up,
// and returns the order already saved under it instead of placing another. A
// crash after the commit, a lost clean-up, an expired lock or two racing retries
// all end with exactly one order, and the retry reports that same order.

export type SubmitOutcome =
  | { ok: true; order: CreatedOrder; replayed: boolean }
  | { ok: false; message: string }
  | { ok: false; error: unknown };

export interface SubmitHooks {
  /** Runs right after the order's transaction committed. Only tests set it, to simulate a crash there. */
  afterCommit?: () => Promise<void>;
}

/** Saves the draft's order once: the one already under its reference, or a new one with that reference. */
async function placeOnce(ctx: TenantContext, customerEmail: string, lines: { product: string; quantity: number }[], pending: PendingSubmit) {
  const attempt = () =>
    forTenant(ctx, async (db) => {
      const existing = await findOrderByRef(db, ctx.orgId, pending.order_ref);
      if (existing) {
        // The reference is this draft's, so this is the order an earlier submit saved.
        // A different customer would mean a reference clash with another order.
        if (existing.customer_email.toLowerCase() !== customerEmail.toLowerCase()) throw new ReferenceClash();
        const { customer_email: _email, ...order } = existing;
        return { order, replayed: true };
      }
      const order = await createOrder(db, ctx.orgId, { customerEmail, orderDate: pending.order_date, lines }, ctx.userId, pending.order_ref);
      return { order, replayed: false };
    });
  try {
    return await attempt();
  } catch (error) {
    // Another submit inserted the same reference first (we waited on its row lock,
    // then hit the unique key, and this transaction rolled back): read its order.
    if ((error as { code?: string }).code === "23505") return attempt();
    throw error;
  }
}

class ReferenceClash extends ToolProblem {
  constructor() {
    super("The draft's order reference is already used by another order, so nothing was saved. Call submit_draft again: it will use a new reference.");
  }
}

export async function submitDraft(ctx: TenantContext, state: DurableObjectStub<UserState>, hooks: SubmitHooks = {}): Promise<SubmitOutcome> {
  const today = new Date().toISOString().slice(0, 10);
  const claim = await state.claimSubmit({ order_ref: newOrderRef(today), order_date: today });
  if (!claim.ok) return { ok: false, message: claim.message };

  let placed: { order: CreatedOrder; replayed: boolean };
  try {
    placed = await placeOnce(ctx, claim.draft.customer_email!, claim.draft.lines, claim.pending);
  } catch (error) {
    // Not saved, or we can't tell (the reference is kept, so a retry finds it if it was).
    await state.abandonSubmit(claim.token, error instanceof ReferenceClash);
    return { ok: false, error };
  }

  // From here on the order IS saved. Nothing below may report it as failed.
  await hooks.afterCommit?.();
  if (!placed.replayed) await publishAfterCommit(envelopeFor(ctx)); // step 15: the order's events (never throws)
  try {
    await state.finishSubmit(claim.token);
  } catch (error) {
    // The draft stays behind with its reference: the next submit_draft returns this
    // same order and clears it. Still a success for this call.
    console.error(JSON.stringify({ event: "draft_cleanup_failed", org: ctx.orgId, requestId: ctx.requestId, error: errorCode(error) }));
  }
  return { ok: true, ...placed };
}
