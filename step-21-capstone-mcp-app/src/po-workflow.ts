import { env, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { writeAudit } from "./audit";
import { cancelByService, PO_SERVICE, poState, recordReminder, sendToSupplier, type PoStatus } from "./purchase-orders";
import { getCompanySettings } from "./settings";
import { currentRole, parseEnvelope, type TenantContext, type TenantEnvelope } from "./tenant";

// The PO approval Workflow: one durable run per approved purchase order.
//
//   cool-off                 a short sleep, so a mistaken approval can still be cancelled
//   send to supplier         re-checks the approver is STILL a manager (D1, now), then
//                            writes the outbox row and the "sent" status (Neon)
//   wait for delivery n      sleeps, using no CPU, until confirm_delivery or
//                            cancel_purchase_order wakes it, or the delivery is late
//   check the order n        the event only says "look now": the status comes from Neon
//   send reminder n          a late delivery: one po_reminders row, then wait again
//
// Durable execution: each step.do's result is saved. After a crash or a deploy
// the run resumes at the first unfinished step and replays the saved results, so
// everything the run decides comes from step results, never from outside a step.
//
// Work with no person behind it: the reminders act as the service identity
// service:po-workflow (least scope: it can only write reminders and its own
// status rows), and the audit log says so. Sending acts for the approver, so it
// re-checks the approver's rights right before the write.

/** Retries for steps that talk to Neon or D1: a short outage heals itself, a bug doesn't. */
const DB_STEP = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" } as const;

/** The event confirm_delivery and cancel_purchase_order send to wake the run. */
export const PO_EVENT = "po-update";
/** At most this many reminders per order, then the run ends (the dashboard still shows it late). */
export const MAX_REMINDERS = 10;
/** Wake-ups that weren't a delivery or a cancellation, before the run stops listening. */
const MAX_WAITS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface PoRunParams {
  envelope: TenantEnvelope; // the approver
  ref: string;
}

export interface PoRunOutput {
  ref: string;
  outcome: "received" | "cancelled" | "refused" | "gave_up";
  reminders: number;
  reason: string | null;
}

/**
 * The run's ID: one per company and PO, so approving twice can't start two runs.
 * Workflow IDs allow letters, digits, - and _ (up to 100 characters).
 */
export function poRunId(orgId: string, ref: string): string {
  return `po-${orgId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60)}-${ref}`;
}

/** Reads the params from untrusted input: the payload is checked like any other. */
export function parsePoRunParams(value: unknown): PoRunParams | null {
  if (!value || typeof value !== "object") return null;
  const { envelope, ref } = value as Record<string, unknown>;
  const parsed = parseEnvelope(envelope);
  if (!parsed || typeof ref !== "string" || !/^PO-[0-9]{8}-[A-Z0-9]{6}$/.test(ref)) return null;
  return { envelope: parsed, ref };
}

const done = (status: PoStatus) => status === "received" || status === "cancelled";

export class PoApprovalWorkflow extends WorkflowEntrypoint<Env, PoRunParams> {
  async run(event: WorkflowEvent<PoRunParams>, step: WorkflowStep): Promise<PoRunOutput> {
    const params = parsePoRunParams(event.payload);
    if (!params || event.instanceId !== poRunId(params.envelope.orgId, params.ref)) {
      throw new NonRetryableError("Bad PO run params: no tenant envelope, or the PO doesn't match the run.");
    }
    const { envelope, ref } = params;
    const ctx = { orgId: envelope.orgId };
    const service: Pick<TenantContext, "orgId" | "requestId"> = { orgId: envelope.orgId, requestId: envelope.requestId };
    const log = (what: string, fields: Record<string, unknown> = {}) =>
      console.log(JSON.stringify({ event: what, org: envelope.orgId, requestId: envelope.requestId, ref, ...fields }));

    // A short cool-off after the approval: cancel_purchase_order, or removing or
    // demoting the approver, still stops the order before it goes out.
    await step.sleep("cool-off", this.env.PO_SEND_DELAY as WorkflowSleepDuration);

    // Authority at run time, checked INSIDE the step, right before the write.
    const sent = await step.do("send to supplier", DB_STEP, async () => {
      const role = await currentRole(this.env.AUTH_DB, envelope.orgId, envelope.userId);
      if (role !== "manager") {
        const reason =
          role === null
            ? "Not sent: the manager who approved it is no longer a member of the company."
            : "Not sent: the person who approved it is no longer a manager.";
        const status = await cancelByService(ctx, ref, reason);
        await writeAudit(service, PO_SERVICE, "po_workflow_send", "forbidden", 0);
        return { sent: false, refused: true, status, reason };
      }
      const result = await sendToSupplier(ctx, ref);
      if (result.sent) await writeAudit(service, envelope.userId, "po_workflow_send", "ok", 0);
      return { ...result, refused: false, reason: result.sent ? null : `Not sent: the order was already ${result.status.replace("_", " ")}.` };
    });
    log("po_send", { sent: sent.sent, status: sent.status });
    if (!sent.sent) return { ref, outcome: sent.refused ? "refused" : sent.status === "received" ? "received" : "cancelled", reminders: 0, reason: sent.reason };

    // How long to wait: the supplier's delivery days plus the company's grace
    // days, then a reminder every grace period. Read once, in a step.
    const timing = await step.do("read the delivery timing", DB_STEP, async () => {
      const [state, settings] = await Promise.all([poState(ctx, ref), getCompanySettings(ctx)]);
      return { lead: state.lead_time_days, every: settings.reminder_after_days };
    });

    let reminders = 0;
    let waitDays = timing.lead + timing.every;
    for (let i = 1; i <= MAX_WAITS; i++) {
      let woken = true;
      try {
        await step.waitForEvent(`wait for delivery ${i}`, { type: PO_EVENT, timeout: waitDays * DAY_MS });
      } catch {
        woken = false; // the wait timed out: the delivery is late
      }
      const state = await step.do(`check the order ${i}`, DB_STEP, async () => (await poState(ctx, ref)).status);
      if (done(state)) {
        log("po_run_end", { status: state, reminders });
        return { ref, outcome: state === "received" ? "received" : "cancelled", reminders, reason: null };
      }
      // Woken, but the order is still open (a stale event): keep the same wait.
      if (woken) continue;
      if (reminders >= MAX_REMINDERS) break;
      const n = reminders + 1;
      const reminded = await step.do(`send reminder ${n}`, DB_STEP, async () => {
        const result = await recordReminder(ctx, ref, n);
        if (result.recorded) await writeAudit(service, PO_SERVICE, "po_workflow_remind", "ok", 0);
        return result;
      });
      if (!reminded.recorded) return { ref, outcome: reminded.status === "received" ? "received" : "cancelled", reminders, reason: null };
      reminders = n;
      log("po_reminder", { n });
      waitDays = timing.every;
    }
    return { ref, outcome: "gave_up", reminders, reason: `Stopped watching after ${reminders} reminder(s); the order is still open.` };
  }
}

/**
 * Starts the run for an approved PO, once. A second approval (or a retry) finds
 * the run that exists and starts nothing; if the first start failed, it starts it now.
 */
export async function startPoRun(
  envelope: TenantEnvelope,
  ref: string,
  options: { newApproval: boolean },
  // Replaceable only so a test can hand it a run that errored.
  binding: Pick<Workflow<PoRunParams>, "get" | "create"> = env.PO_APPROVAL,
): Promise<"started" | "running"> {
  // A repeated approval: the run most likely exists already, so look first.
  if (!options.newApproval) {
    let instance: WorkflowInstance | null = null;
    try {
      instance = await binding.get(poRunId(envelope.orgId, ref));
    } catch {
      // Not found: the first start failed, so start it now (below).
    }
    if (instance) {
      const { status } = await instance.status();
      // A run that failed for good (its send step ran out of retries during an
      // outage) or was stopped would leave the PO "approved" forever: nothing
      // else sends it. Restart it: it begins again with the cool-off, and its
      // send step re-reads the PO and the approver's role, so a restart can't
      // send a cancelled order or act for someone who lost the right.
      if (status === "errored" || status === "terminated") {
        await instance.restart();
        return "started";
      }
      return "running";
    }
  }
  try {
    await binding.create({ id: poRunId(envelope.orgId, ref), params: { envelope, ref } });
    return "started";
  } catch (error) {
    // The ID is fixed per PO, so a second approval (or two at once) finds the run that exists.
    if (/already exists/i.test(String((error as Error)?.message))) return "running";
    throw error;
  }
}

/**
 * Wakes the run so it re-reads the PO (a delivery or a cancellation). Only a PO
 * that was approved has a run. Best effort: the run also wakes on its own.
 */
export async function wakePoRun(orgId: string, ref: string): Promise<void> {
  try {
    const instance = await env.PO_APPROVAL.get(poRunId(orgId, ref));
    await instance.sendEvent({ type: PO_EVENT, payload: {} });
  } catch {
    // The run already ended, or it was approved before this server version: nothing to wake.
  }
}
