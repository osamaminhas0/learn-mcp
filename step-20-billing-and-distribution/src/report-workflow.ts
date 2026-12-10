import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { placementOf } from "./placement";
import { planStillCovers } from "./billing";
import {
  APPROVAL_EVENT,
  APPROVAL_TIMEOUT,
  approvalSchema,
  buildSummary,
  cancelReport,
  CONFIRM_EVENT,
  CONFIRM_THRESHOLD,
  CONFIRM_TIMEOUT,
  confirmationAuthority,
  decide,
  hasAnswer,
  monthsOf,
  monthStep,
  parseReportParams,
  PUBLISH_STEP,
  publishAuthority,
  readMonth,
  ReportCancelled,
  saveReport,
  SAVE_STEP,
  UnknownReport,
  type DecisionRow,
  type MonthPage,
  type ReportParams,
} from "./reports";

// The sales report Workflow (step 13, extended in step 14): one durable job per
// report, and in step 14 the engine behind each generate_sales_report TASK.
//
//   (over 12 months only)             wait for the starter's "yes", then re-check
//                                     it in Neon and D1 (authority at run time)
//   read month 2026-01 ... 2026-12    one page per month, summed by Postgres
//   (build the summary)               pure, from the pages: needs no step
//   save report                       writes report_results once
//   wait for approval                 sleeps, using no CPU, until approve_report
//   cool-off after approval           a short sleep, so a mistaken approval can be stopped
//   publish                           re-checks rights in D1, then records the decision
//
// Durable execution: each step.do's return value is saved by Cloudflare. If the
// Worker is redeployed or crashes, the run resumes at the first unfinished step,
// and the finished ones are NOT run again; their saved results are replayed. So
// everything the run needs later must come from a step's return value, never
// from a variable set outside a step.

/** Retries for steps that talk to Neon: a short outage heals itself, a bug doesn't. */
const DB_STEP = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" } as const;

export interface ReportOutput {
  report_id: string;
  decision: DecisionRow["decision"] | "cancelled";
  reason: string | null;
}

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<ReportOutput> {
    // The params are input like any other: checked before anything is touched.
    const params = parseReportParams(event.payload);
    if (!params || params.reportId !== event.instanceId) throw new NonRetryableError("Bad report params: no tenant envelope, or the report ID doesn't match the run.");
    const { envelope, reportId, period, plan } = params;
    const months = monthsOf(period);

    // The company's database, through the tenant router (the same one tools use).
    const where = async () => ({ orgId: envelope.orgId, ...(await placementOf(envelope.orgId)) });
    // A forged or mixed-up run must not be retried 3 times: it fails at once.
    const fatal = (error: unknown): never => {
      if (error instanceof UnknownReport) throw new NonRetryableError(error.message);
      throw error;
    };

    // Step 14: a report over a year reads a lot of data, so it waits for the
    // starter to confirm the size (the task shows input_required meanwhile).
    if (period.count > CONFIRM_THRESHOLD) {
      // An answer may arrive before the run gets here; Workflows also buffer an
      // event sent early, but reading Neon first makes it certain.
      const answered = await step.do("look for an early answer", DB_STEP, async () => hasAnswer(await where(), reportId));
      if (!answered) {
        try {
          await step.waitForEvent("wait for size confirmation", { type: CONFIRM_EVENT, timeout: CONFIRM_TIMEOUT });
        } catch {
          const ended = await step.do("record no answer", DB_STEP, async () =>
            cancelReport(await where(), reportId, `Cancelled: nobody confirmed the ${period.count}-month report within ${CONFIRM_TIMEOUT}.`, null),
          );
          return { report_id: reportId, decision: "cancelled", reason: ended.reason };
        }
      }
      // The event only says "look now": the answer itself, and who gave it, come
      // from Neon, and the starter's membership from D1, read at this moment.
      const check = await step.do("check the answer", DB_STEP, async () => confirmationAuthority(this.env.AUTH_DB, await where(), envelope, reportId));
      console.log(JSON.stringify({ event: "report_confirmation_check", org: envelope.orgId, requestId: envelope.requestId, reportId, ok: check.ok }));
      if (!check.ok) return { report_id: reportId, decision: "cancelled", reason: check.reason };
    }

    // Step 20: the company's plan, re-checked at run time (Neon, right now). A
    // report started on a paid plan stops here if the subscription was cancelled
    // or downgraded while it waited, instead of finishing on a plan it no longer has.
    const stopIfDowngraded = async (when: string): Promise<ReportOutput | null> => {
      const check = await step.do(`check the plan ${when}`, DB_STEP, async () => planStillCovers(envelope.orgId, plan));
      console.log(JSON.stringify({ event: "report_plan_check", org: envelope.orgId, requestId: envelope.requestId, reportId, when, ok: check.ok }));
      if (check.ok) return null;
      const ended = await step.do(`stop on the plan change ${when}`, DB_STEP, async () => cancelReport(await where(), reportId, check.reason, null));
      return { report_id: reportId, decision: "cancelled", reason: ended.reason };
    };
    const stoppedBefore = await stopIfDowngraded("before reading");
    if (stoppedBefore) return stoppedBefore;

    // Audit fix E: a cancellation in Neon is final even if terminate() failed or
    // raced, so every month step and the save step check it, and the run ends here
    // as "cancelled" instead of going on to save a result.
    const pages: MonthPage[] = [];
    for (let i = 0; i < months.length; i++) {
      // Deterministic names ("read month 2026-03"): the name is how a resumed run finds a saved result.
      const page: MonthPage | { cancelled: string } = await step.do(monthStep(months[i]), DB_STEP, async () =>
        readMonth(await where(), reportId, period, i).catch((error: unknown) => {
          if (error instanceof ReportCancelled) return { cancelled: error.message };
          return fatal(error);
        }),
      );
      if ("cancelled" in page) return { report_id: reportId, decision: "cancelled", reason: page.cancelled };
      pages.push(page);
    }

    // Pure arithmetic on saved step results, so it gives the same answer on every replay.
    const summary = buildSummary(period, pages);
    const stoppedBeforeSave = await stopIfDowngraded("before saving");
    if (stoppedBeforeSave) return stoppedBeforeSave;
    const saved = await step.do(SAVE_STEP, DB_STEP, async () => saveReport(await where(), reportId, summary));
    if (!saved.saved) return { report_id: reportId, decision: "cancelled", reason: saved.reason };

    // The instance hibernates here: no CPU, no memory, no cost, for up to 7 days.
    // approve_report wakes it with sendEvent. If nobody approves in time,
    // waitForEvent throws, and the report is recorded as expired instead.
    let approverId: string | null = null;
    try {
      const approval = await step.waitForEvent<{ approverId?: string; requestId?: string }>("wait for approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      approverId = approvalSchema.safeParse(approval.payload).data?.approverId ?? null;
    } catch {
      const expired = await step.do("record expiry", DB_STEP, async () =>
        decide(await where(), reportId, period.count, "expired", null, `No company admin approved the report within ${APPROVAL_TIMEOUT}.`),
      );
      return { report_id: reportId, decision: expired.decision, reason: expired.reason };
    }

    // A short cool-off after approval, so an approval made by mistake (or by an
    // admin who is being removed) can still be stopped: remove or demote the
    // approver in time and the publish step below refuses. It is also what lets a
    // test change someone's role between approval and publishing, for real.
    await step.sleep("cool-off after approval", this.env.REPORT_PUBLISH_DELAY as WorkflowSleepDuration);

    // Authority at run time, checked INSIDE the publish step, right before the write.
    const decision = await step.do(PUBLISH_STEP, DB_STEP, async () => {
      if (!approverId) return decide(await where(), reportId, period.count, "refused", null, "Not published: the approval event named no approver.");
      const authority = await publishAuthority(this.env.AUTH_DB, envelope, approverId);
      console.log(JSON.stringify({ event: "report_publish_check", org: envelope.orgId, requestId: envelope.requestId, reportId, ok: authority.ok }));
      return authority.ok
        ? decide(await where(), reportId, period.count, "published", approverId, null)
        : decide(await where(), reportId, period.count, "refused", approverId, authority.reason);
    });
    return { report_id: reportId, decision: decision.decision, reason: decision.reason };
  }
}
