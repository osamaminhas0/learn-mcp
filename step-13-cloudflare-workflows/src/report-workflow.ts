import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { placementOf } from "./placement";
import {
  APPROVAL_EVENT,
  APPROVAL_TIMEOUT,
  approvalSchema,
  buildSummary,
  decide,
  MONTH_STEPS,
  parseReportParams,
  PUBLISH_STEP,
  publishAuthority,
  readMonth,
  saveReport,
  SAVE_STEP,
  UnknownReport,
  type DecisionRow,
  type MonthPage,
  type ReportParams,
} from "./reports";

// The generate_sales_report Workflow (step 13): one durable job per report.
//
//   read month 01 ... read month 12   one page each, summed by Postgres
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
  decision: DecisionRow["decision"];
  reason: string | null;
}

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<ReportOutput> {
    // The params are input like any other: checked before anything is touched.
    const params = parseReportParams(event.payload);
    if (!params || params.reportId !== event.instanceId) throw new NonRetryableError("Bad report params: no tenant envelope, or the report ID doesn't match the run.");
    const { envelope, reportId, year } = params;

    // The company's database, through the tenant router (the same one tools use).
    const where = async () => ({ orgId: envelope.orgId, ...(await placementOf(envelope.orgId)) });
    // A forged or mixed-up run must not be retried 3 times: it fails at once.
    const fatal = (error: unknown): never => {
      if (error instanceof UnknownReport) throw new NonRetryableError(error.message);
      throw error;
    };

    const pages: MonthPage[] = [];
    for (let month = 1; month <= 12; month++) {
      // Deterministic names ("read month 03"): the name is how a resumed run finds a saved result.
      pages.push(await step.do(MONTH_STEPS[month - 1], DB_STEP, async () => readMonth(await where(), reportId, year, month).catch(fatal)));
    }

    // Pure arithmetic on saved step results, so it gives the same answer on every replay.
    const summary = buildSummary(year, pages);
    await step.do(SAVE_STEP, DB_STEP, async () => saveReport(await where(), reportId, summary));

    // The instance hibernates here: no CPU, no memory, no cost, for up to 7 days.
    // approve_report wakes it with sendEvent. If nobody approves in time,
    // waitForEvent throws, and the report is recorded as expired instead.
    let approverId: string | null = null;
    try {
      const approval = await step.waitForEvent<{ approverId?: string; requestId?: string }>("wait for approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      approverId = approvalSchema.safeParse(approval.payload).data?.approverId ?? null;
    } catch {
      const expired = await step.do("record expiry", DB_STEP, async () =>
        decide(await where(), reportId, "expired", null, `No company admin approved the report within ${APPROVAL_TIMEOUT}.`),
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
      if (!approverId) return decide(await where(), reportId, "refused", null, "Not published: the approval event named no approver.");
      const authority = await publishAuthority(this.env.AUTH_DB, envelope, approverId);
      console.log(JSON.stringify({ event: "report_publish_check", org: envelope.orgId, requestId: envelope.requestId, reportId, ok: authority.ok }));
      return authority.ok
        ? decide(await where(), reportId, "published", approverId, null)
        : decide(await where(), reportId, "refused", approverId, authority.reason);
    });
    return { report_id: reportId, decision: decision.decision, reason: decision.reason };
  }
}
