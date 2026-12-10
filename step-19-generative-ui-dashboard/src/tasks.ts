import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { untrusted } from "./untrusted";
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  cancelReport,
  CONFIRM_EVENT,
  findReport,
  recordConfirmation,
  reportStatus,
  type ReportRecord,
  type ReportStatus,
} from "./reports";
import type { TenantContext } from "./tenant";
import { READ_SCOPE, WRITE_SCOPE } from "./auth-config";
import { requireScope } from "./scopes";
import { recordAudit } from "./audit";
import type { Outcome } from "./log";
import { RATE_LIMIT, userStateFor } from "./user-state";

// The MCP Tasks extension (step 14), backed by the step 13 Workflow.
//
// A task handle IS the report_id, which is also the Workflow instance ID, so
// any copy of this stateless Worker can answer for any task: there is no task
// table and nothing in memory. The task's state is read the same way
// get_report_status reads it (Neon first, then the instance), and mapped to the
// five Tasks statuses:
//
//   report state                         task status
//   waiting_for_confirmation          -> input_required (with an elicitation form)
//   running                           -> working (progress in statusMessage)
//   waiting_for_approval and later    -> completed (result: the report)
//   cancelled                         -> cancelled
//   failed                            -> failed (error: a JSON-RPC error)
//
// Every method first looks the task up in the CALLER'S company (findReport runs
// under forTenant and row-level security). A handle from another company, or a
// guess, is "not found" (-32602), the same answer as an ID that never existed,
// so a probe learns nothing, and Cloudflare is never asked about it.

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
/** The key of the one input request this server ever asks for; keys are never reused within a task. */
export const CONFIRM_KEY = "confirm_size";
/** How often a client should poll: a month page takes about a second. */
export const POLL_INTERVAL_MS = 3000;

type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

/** Did THIS request's client declare the Tasks extension? The server may only answer with a task if so. */
export function clientSupportsTasks(extra: unknown): boolean {
  // The SDK hands over the request's _meta envelope, keyed by the reserved _meta names.
  const req = (extra as { mcpReq?: { envelope?: Record<string, unknown>; _meta?: Record<string, unknown> } } | undefined)?.mcpReq;
  const declared = (req?.envelope?.[CLIENT_CAPABILITIES] ?? req?._meta?.[CLIENT_CAPABILITIES]) as { extensions?: Record<string, unknown> } | undefined;
  return declared?.extensions?.[TASKS_EXTENSION] !== undefined;
}

function statusOfTask(s: ReportStatus): TaskStatus {
  switch (s.state) {
    case "waiting_for_confirmation":
      return "input_required";
    case "running":
      return "working";
    case "cancelled":
      return "cancelled";
    case "failed":
      return "failed";
    default:
      // The report is saved: the task's job (build the report) is done. Approval
      // and publishing are a separate, admin-only step (approve_report).
      return "completed";
  }
}

export function reportText(s: ReportStatus): string {
  const head =
    `Report ${s.report_id} (${s.from_month} to ${s.to_month}, ${s.months} months): ${s.state.replaceAll("_", " ")}. ${s.current_step}` +
    (s.reason ? ` ${s.reason}` : "") +
    (s.error ? ` Error: ${s.error}` : "");
  if (!s.report) return head;
  const r = s.report;
  return (
    `${head}\nTotals: ${r.totals.orders} orders, ${r.totals.units} units, revenue ${r.totals.revenue} PKR. Best month: ${r.best_month ?? "none"}.` +
    `\nBy month: ${r.by_month.filter((m) => m.orders).map((m) => `${m.month} ${m.revenue}`).join(", ") || "no orders"}` +
    `\nTop products: ${r.top_products.map((p) => `${untrusted(p.name)} (${p.revenue})`).join(", ") || "none"}` +
    `\nTop customers: ${r.top_customers.map((c) => `${untrusted(c.name)} (${c.revenue})`).join(", ") || "none"}` +
    (r.partial ? "\nNote: some months had over 500 products or customers, so the top lists may be incomplete." : "")
  );
}

/** The form the client shows the user while the task is input_required. */
export function confirmRequest(s: ReportStatus) {
  return {
    method: "elicitation/create",
    params: {
      mode: "form",
      message:
        `This sales report covers ${s.months} months (${s.from_month} to ${s.to_month}), more than a year of orders. ` +
        `It reads every order in that period, one month at a time. Run it?`,
      requestedSchema: {
        type: "object",
        properties: {
          confirm: { type: "boolean", title: `Run the ${s.months}-month report`, description: "Yes runs it now; no cancels it.", default: true },
        },
        required: ["confirm"],
      },
    },
  };
}

/**
 * The task as the Tasks extension's wire object (flat: Task fields plus, by
 * status, inputRequests, result or error). `ttlMs` is null: the report and its
 * outcome are kept in Neon, so the handle never expires on our side.
 */
export function taskView(record: ReportRecord, s: ReportStatus) {
  const status = statusOfTask(s);
  const task = {
    taskId: s.report_id,
    status,
    statusMessage: s.reason ? `${s.current_step} ${s.reason}` : s.current_step,
    createdAt: record.started_at,
    lastUpdatedAt: record.updated_at,
    ttlMs: null,
    ...(status === "working" || status === "input_required" ? { pollIntervalMs: POLL_INTERVAL_MS } : {}),
  };
  if (status === "input_required") return { ...task, inputRequests: { [CONFIRM_KEY]: confirmRequest(s) } };
  if (status === "completed") return { ...task, result: { content: [{ type: "text", text: reportText(s) }], structuredContent: s } };
  if (status === "failed") return { ...task, error: { code: -32603, message: s.error ?? "The report's run failed." } };
  return task;
}

/** The report's record and status in the caller's company, or null. */
export async function loadReport(ctx: TenantContext, reportId: string): Promise<{ record: ReportRecord; status: ReportStatus } | null> {
  const record = await findReport(ctx, reportId);
  if (!record) return null;
  // The instance may be gone (completed runs are kept 3 days on the free plan):
  // Neon still holds the report and how it ended, so that is enough.
  const instance = await env.SALES_REPORT.get(reportId).then((i) => i.status()).catch(() => null);
  return { record, status: reportStatus(record, instance) };
}

/**
 * Terminates a cancelled report's run. A failure is logged, not hidden, but it
 * changes nothing: the cancellation is already in Neon, and the run checks it at
 * every month and before saving.
 */
async function stopRun(ctx: TenantContext, reportId: string): Promise<void> {
  try {
    await env.SALES_REPORT.get(reportId).then((i) => i.terminate());
  } catch (error) {
    console.error(JSON.stringify({ event: "report_terminate_failed", org: ctx.orgId, requestId: ctx.requestId, reportId, error: error instanceof Error ? error.name : "unknown" }));
  }
}

// ---------------------------------------------------------------------------
// The two actions shared by the task methods and the fallback tools.

export type ActionOutcome = { ok: true; status: ReportStatus } | { ok: false; message: string };

/**
 * The starter's answer to the size question. Only the user who started the
 * report may answer (the same company AND the same user), and only while it
 * waits. The answer is stored in Neon first, then the Workflow is woken; the
 * Workflow re-reads it and re-checks the starter's membership itself.
 */
export async function answerSize(ctx: TenantContext, reportId: string, confirm: boolean): Promise<ActionOutcome> {
  const found = await loadReport(ctx, reportId);
  if (!found) return { ok: false, message: "not_found" };
  if (found.record.started_by !== ctx.userId) {
    return { ok: false, message: "Only the user who started this report can answer its confirmation question." };
  }
  if (found.status.state !== "waiting_for_confirmation") {
    return { ok: false, message: `Report ${reportId} is not waiting for a confirmation: its state is '${found.status.state}'.` };
  }
  await recordConfirmation(ctx, reportId, confirm ? "confirmed" : "declined", ctx.userId);
  if (!confirm) {
    // A "no" ends it here and now; the run is stopped too, best effort.
    await cancelReport(ctx, reportId, "Cancelled: the user who started the report declined to run it.", ctx.userId);
    await stopRun(ctx, reportId);
  } else {
    await env.SALES_REPORT.get(reportId).then((i) => i.sendEvent({ type: CONFIRM_EVENT, payload: { requestId: ctx.requestId } }));
  }
  console.log(JSON.stringify({ event: "report_size_answer", org: ctx.orgId, requestId: ctx.requestId, reportId, confirm }));
  const after = await loadReport(ctx, reportId);
  return { ok: true, status: after!.status };
}

/** Why this caller can't cancel this report, or null if they can. Changes nothing. */
export function cancelProblem(ctx: TenantContext, reportId: string, found: NonNullable<Awaited<ReturnType<typeof loadReport>>>): string | null {
  if (found.record.started_by !== ctx.userId && ctx.role !== "admin") {
    return "Only the user who started this report or a company admin can cancel it.";
  }
  const task = statusOfTask(found.status);
  if (task === "completed" || task === "failed" || task === "cancelled") {
    return `Report ${reportId} can't be cancelled: it has already ${task === "completed" ? "finished" : task}.`;
  }
  return null;
}

/**
 * Cancels a report that has not finished: the user who started it or a company
 * admin may. The reason is stored in Neon first (so the state is "cancelled" at
 * once, on any copy of the Worker), then the Workflow run is terminated.
 */
export async function cancelSalesReport(ctx: TenantContext, reportId: string): Promise<ActionOutcome> {
  const found = await loadReport(ctx, reportId);
  if (!found) return { ok: false, message: "not_found" };
  const problem = cancelProblem(ctx, reportId, found);
  if (problem) return { ok: false, message: problem };
  // Audit fix E: the row in Neon IS the cancellation. If the report was saved
  // first, the save won and nothing is cancelled. Stopping the run is only an
  // optimisation: a run that keeps going finds the row and stops itself.
  const outcome = await cancelReport(ctx, reportId, ctx.userId === found.record.started_by ? "Cancelled by the user who started it." : "Cancelled by a company admin.", ctx.userId);
  if (!outcome.cancelled) return { ok: false, message: `Report ${reportId} can't be cancelled: it has already finished.` };
  await stopRun(ctx, reportId);
  console.log(JSON.stringify({ event: "report_cancelled", org: ctx.orgId, requestId: ctx.requestId, reportId }));
  const after = await loadReport(ctx, reportId);
  return { ok: true, status: after!.status };
}

// ---------------------------------------------------------------------------
// The protocol methods.

const taskIdParams = z.object({ taskId: z.string().min(1).max(100) });
// SDK 2.4 lifts inputResponses out of the params into ctx.mcpReq.inputResponses
// (the multi-round-trip seam), so the params may arrive without them.
const updateParams = z.object({
  taskId: z.string().min(1).max(100),
  inputResponses: z.record(z.string(), z.unknown()).optional(),
});
/** An elicitation result, as the client sends it back inside inputResponses. */
const elicitResult = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.object({ confirm: z.boolean().optional() }).loose().optional(),
});

const uuid = z.uuid();
const notFound = () => new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found.");

/** A task ID must name a report of the caller's company; a malformed one is "not found" too. */
async function load(ctx: TenantContext, taskId: string) {
  if (!uuid.safeParse(taskId).success) throw notFound();
  const found = await loadReport(ctx, taskId);
  if (!found) throw notFound();
  return found;
}

/** Advertises the extension and answers tasks/get, tasks/update and tasks/cancel for this request's caller. */
export function attachTasks(server: McpServer, ctx: TenantContext): void {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });

  /**
   * The two write methods get what a write tool gets from the wrapper: the write
   * scope, one call from the user's write limit, and one audit row per call
   * (refusals included). tasks/get is a read: it checks the read scope but is not
   * rate-limited or audited, because clients poll it every few seconds while a
   * task runs, and it changes nothing. The audit row names the method with an
   * underscore (tasks_cancel), because audit_log.tool only allows [a-z0-9_].
   */
  const writeMethod = async <T>(method: string, run: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    const finish = (outcome: Outcome) => recordAudit(ctx, method, outcome, Date.now() - started);
    try {
      requireScope(ctx, WRITE_SCOPE);
    } catch (error) {
      finish("forbidden");
      throw error;
    }
    const rate = await userStateFor(env.USER_STATE, ctx).hit(undefined, "write");
    if (!rate.allowed) {
      finish("rate_limited");
      throw new ProtocolError(
        ProtocolErrorCode.InvalidRequest,
        `Rate limit reached: at most ${RATE_LIMIT} changes per user per minute. Nothing was done. Wait ${rate.retryAfterSeconds} seconds, then try again.`,
        { reason: "rate_limited", retryAfterSeconds: rate.retryAfterSeconds },
      );
    }
    try {
      const result = await run();
      finish("ok");
      return result;
    } catch (error) {
      finish("error");
      throw error;
    }
  };

  server.server.setRequestHandler("tasks/get", { params: taskIdParams }, async ({ taskId }) => {
    requireScope(ctx, READ_SCOPE);
    const { record, status } = await load(ctx, taskId);
    return { resultType: "complete", ...taskView(record, status) };
  });

  server.server.setRequestHandler("tasks/update", { params: updateParams }, async ({ taskId, inputResponses }, request) =>
    writeMethod("tasks_update", async () => {
      await load(ctx, taskId);
      const responses = inputResponses ?? request.mcpReq.inputResponses ?? {};
      // Only the outstanding key counts; anything else is ignored, as the extension says.
      const raw = responses[CONFIRM_KEY];
      if (raw === undefined) return { resultType: "complete" as const };
      const answer = elicitResult.safeParse(raw);
      if (!answer.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `inputResponses.${CONFIRM_KEY} is not an elicitation result.`);
      const confirm = answer.data.action === "accept" && answer.data.content?.confirm !== false;
      const outcome = await answerSize(ctx, taskId, confirm);
      if (!outcome.ok) {
        if (outcome.message === "not_found") throw notFound();
        // Not outstanding any more (already answered or ended): ignored, still acknowledged.
        if (outcome.message.includes("is not waiting")) return { resultType: "complete" as const };
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, outcome.message);
      }
      return { resultType: "complete" as const };
    }),
  );

  server.server.setRequestHandler("tasks/cancel", { params: taskIdParams }, async ({ taskId }) =>
    writeMethod("tasks_cancel", async () => {
      await load(ctx, taskId);
      const outcome = await cancelSalesReport(ctx, taskId);
      if (!outcome.ok) throw outcome.message === "not_found" ? notFound() : new ProtocolError(ProtocolErrorCode.InvalidParams, outcome.message);
      return { resultType: "complete" as const };
    }),
  );
}
