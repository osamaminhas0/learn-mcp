import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { placementOf } from "../src/placement";
import { buildSummary, cancelReport, CONFIRM_EVENT, findReport, readMonth, recordReport, saveReport } from "../src/reports";
import { loadFixture, sqlAs } from "./db";
import { callTool, connect, db, rpc, taskRpc, uniqueEmail, type Connection } from "./helpers";

// Step 14: the sales report Workflow as an MCP task (the Tasks extension,
// io.modelcontextprotocol/tasks), driven the way a Tasks-capable client drives
// it: tools/call returns a task handle, then tasks/get, tasks/update and
// tasks/cancel. Everything runs for real in the local Workers runtime.
//
// The fixture company has January 2026 230 and February 2026 300 (total 530).

/* eslint-disable @typescript-eslint/no-explicit-any -- wire results vary by status */

const generate = (who: Connection, args: Record<string, unknown>) =>
  taskRpc(who.token, "tools/call", { name: "generate_sales_report", arguments: args });

const getTask = (who: Connection, taskId: string) => taskRpc(who.token, "tasks/get", { taskId });

/** Polls tasks/get until the task reaches `status`. */
async function waitForTask(who: Connection, taskId: string, status: string): Promise<any> {
  let last: any;
  await vi.waitFor(
    async () => {
      last = (await getTask(who, taskId)).result;
      expect(last?.status).toBe(status);
    },
    { timeout: 40_000, interval: 300 },
  );
  return last;
}

/** Starts a task and checks the CreateTaskResult's shape. */
async function startTask(who: Connection, args: Record<string, unknown>): Promise<string> {
  const reply = await generate(who, args);
  expect(reply.error, JSON.stringify(reply)).toBeUndefined();
  const created = reply.result;
  expect(created.resultType, JSON.stringify(created).slice(0, 600)).toBe("task");
  expect(created.taskId).toMatch(/^[0-9a-f-]{36}$/);
  expect(["working", "input_required"]).toContain(created.status);
  expect(created.ttlMs).toBeNull();
  expect(created.pollIntervalMs).toBe(3000);
  expect(Date.parse(created.createdAt)).not.toBeNaN();
  // A task handle, not a tool result. (SDK 2.4 adds an empty content array to
  // every tools/call result that has no "task" key; clients go by resultType.)
  expect(created.content ?? []).toEqual([]);
  expect(created.structuredContent).toBeUndefined();
  return created.taskId;
}

async function addMember(who: Connection, orgId: string) {
  await db()
    .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), orgId, who.userId, new Date().toISOString())
    .run();
}

const monthsRead = async (orgId: string, reportId: string) =>
  (await sqlAs<{ n: number }>("owner", orgId, "SELECT count(*)::int AS n FROM report_progress WHERE org_id = $1 AND report_id = $2 AND step LIKE 'read month %'", [orgId, reportId]))[0].n;

describe("generate_sales_report as a task", () => {
  let admin: Connection;

  beforeAll(async () => {
    admin = await connect({ email: uniqueEmail("task-admin"), name: "Task Admin", signUp: true });
    await loadFixture(admin.orgId);
  });

  it("returns a task handle at once; tasks/get reports progress, then the finished report as the result", async () => {
    const taskId = await startTask(admin, { from_month: "2025-03", to_month: "2026-02" });
    const done = await waitForTask(admin, taskId, "completed");
    expect(done.resultType).toBe("complete");
    expect(done.taskId).toBe(taskId);
    expect(done.pollIntervalMs).toBeUndefined(); // nothing left to poll for
    expect(done.result.content[0].text).toMatch(/Totals: 3 orders, 8 units, revenue 530 PKR/);
    expect(done.result.structuredContent).toMatchObject({
      report_id: taskId,
      from_month: "2025-03",
      to_month: "2026-02",
      months: 12,
      state: "waiting_for_approval",
      report: { totals: { orders: 3, units: 8, revenue: 530 }, best_month: "2026-02" },
    });
    expect(Date.parse(done.lastUpdatedAt)).toBeGreaterThanOrEqual(Date.parse(done.createdAt));
    // The step 13 tools see the same report: one source of truth.
    const status = await callTool(admin.token, "get_report_status", { report_id: taskId });
    expect(status.result.structuredContent.state).toBe("waiting_for_approval");
  }, 60_000);

  it("a client that did NOT declare the Tasks extension gets a plain tool result instead", async () => {
    const reply = await callTool(admin.token, "generate_sales_report", { from_month: "2026-01", to_month: "2026-02" });
    expect(reply.result.resultType).toBe("complete");
    expect(reply.result.taskId).toBeUndefined();
    expect(reply.result.structuredContent).toMatchObject({ months: 2, from_month: "2026-01", to_month: "2026-02" });
    expect(reply.result.content[0].text).toMatch(/Call get_report_status with report_id/);
  });

  it("the server advertises the Tasks extension", async () => {
    const discover = await rpc(admin.token, "server/discover", {});
    expect(discover.result.capabilities.extensions["io.modelcontextprotocol/tasks"]).toEqual({});
  });

  it("refuses a period over 24 months, a future month and a reversed range", async () => {
    for (const args of [
      { from_month: "2024-01", to_month: "2026-01" },
      { to_month: "2099-01" },
      { from_month: "2026-02", to_month: "2026-01" },
    ]) {
      const reply = await generate(admin, args);
      expect(reply.result.isError, JSON.stringify(args)).toBe(true);
    }
  });
});

describe("input_required: confirming a report over a year", () => {
  let admin: Connection;

  beforeAll(async () => {
    admin = await connect({ email: uniqueEmail("confirm-admin"), name: "Confirm Admin", signUp: true });
    await loadFixture(admin.orgId);
  });

  it("an 18-month report waits with an elicitation form, then runs when the starter says yes", async () => {
    const taskId = await startTask(admin, { from_month: "2025-01", to_month: "2026-06" });
    const waiting = await waitForTask(admin, taskId, "input_required");
    const request = waiting.inputRequests.confirm_size;
    expect(request.method).toBe("elicitation/create");
    expect(request.params.mode).toBe("form");
    expect(request.params.message).toMatch(/covers 18 months \(2025-01 to 2026-06\), more than a year/);
    expect(request.params.requestedSchema.properties.confirm.type).toBe("boolean");
    expect(await monthsRead(admin.orgId, taskId)).toBe(0); // nothing read before the answer

    const ack = await taskRpc(admin.token, "tasks/update", { taskId, inputResponses: { confirm_size: { action: "accept", content: { confirm: true } } } });
    expect(ack.result).toMatchObject({ resultType: "complete" });

    const done = await waitForTask(admin, taskId, "completed");
    expect(done.result.structuredContent).toMatchObject({ months: 18, report: { totals: { revenue: 530 } } });
    expect(await monthsRead(admin.orgId, taskId)).toBe(18);
  }, 60_000);

  it("a 'no' (decline) cancels the task before anything is read", async () => {
    const taskId = await startTask(admin, { from_month: "2025-01", to_month: "2026-06" });
    await waitForTask(admin, taskId, "input_required");
    await taskRpc(admin.token, "tasks/update", { taskId, inputResponses: { confirm_size: { action: "decline" } } });
    const cancelled = await waitForTask(admin, taskId, "cancelled");
    expect(cancelled.statusMessage).toMatch(/declined to run it/);
    expect(await monthsRead(admin.orgId, taskId)).toBe(0);
  }, 60_000);

  it("only the user who started the task may answer it, even within the same company", async () => {
    const other = await connect({ email: uniqueEmail("not-starter"), name: "Other", signUp: true });
    await addMember(other, admin.orgId);
    const asOther = await connect({ email: other.email, pickOrgId: admin.orgId });
    const taskId = await startTask(admin, { from_month: "2025-01", to_month: "2026-06" });
    const reply = await taskRpc(asOther.token, "tasks/update", { taskId, inputResponses: { confirm_size: { action: "accept", content: { confirm: true } } } });
    expect(reply.error?.code).toBe(-32602);
    expect(reply.error?.message).toMatch(/Only the user who started this report can answer/);
    expect((await getTask(admin, taskId)).result.status).toBe("input_required");
  }, 60_000);

  it("authority at run time: a starter removed while the task waits is cancelled, not run", async () => {
    const owner = await connect({ email: uniqueEmail("remover"), name: "Remover", signUp: true });
    await loadFixture(owner.orgId);
    const starter = await connect({ email: uniqueEmail("removed"), name: "Removed", signUp: true });
    await addMember(starter, owner.orgId);
    const asStarter = await connect({ email: starter.email, pickOrgId: owner.orgId });
    const taskId = await startTask(asStarter, { from_month: "2025-01", to_month: "2026-06" });
    await waitForTask(owner, taskId, "input_required");

    // The starter's "yes" is on record (as if they answered a moment ago)...
    await sqlAs("owner", owner.orgId, "INSERT INTO report_confirmations (org_id, report_id, answer, answered_by) VALUES ($1, $2, 'confirmed', $3)", [owner.orgId, taskId, starter.userId]);
    // ...then they are removed from the company before the Workflow acts on it.
    await db().prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(starter.userId, owner.orgId).run();
    await env.SALES_REPORT.get(taskId).then((i) => i.sendEvent({ type: CONFIRM_EVENT, payload: { requestId: "test" } }));

    const cancelled = await waitForTask(owner, taskId, "cancelled");
    expect(cancelled.statusMessage).toMatch(/no longer a member of the company, so it was not run/);
    expect(await monthsRead(owner.orgId, taskId)).toBe(0);
    const [row] = await sqlAs<{ cancelled_by: string | null }>("owner", owner.orgId, "SELECT cancelled_by FROM report_cancellations WHERE org_id = $1 AND report_id = $2", [owner.orgId, taskId]);
    expect(row.cancelled_by).toBeNull(); // the server cancelled it, not a person
  }, 60_000);

  it("the fallback tools do the same for clients without Tasks: confirm_report_size, then get_report_status", async () => {
    const started = await callTool(admin.token, "generate_sales_report", { from_month: "2025-01", to_month: "2026-06" });
    expect(started.result.structuredContent.state).toBe("waiting_for_confirmation");
    expect(started.result.content[0].text).toMatch(/call confirm_report_size/);
    const reportId = started.result.structuredContent.report_id;
    const confirmed = await callTool(admin.token, "confirm_report_size", { report_id: reportId, confirm: true });
    expect(confirmed.result.isError).toBeFalsy();
    await vi.waitFor(async () => {
      const s = await callTool(admin.token, "get_report_status", { report_id: reportId });
      expect(s.result.structuredContent.state).toBe("waiting_for_approval");
    }, { timeout: 40_000, interval: 300 });
  }, 60_000);
});

describe("cancellation", () => {
  let admin: Connection;

  beforeAll(async () => {
    admin = await connect({ email: uniqueEmail("cancel-admin"), name: "Cancel Admin", signUp: true });
    await loadFixture(admin.orgId);
  });

  it("tasks/cancel terminates the task's Workflow run", async () => {
    const taskId = await startTask(admin, { from_month: "2025-01", to_month: "2026-06" });
    await waitForTask(admin, taskId, "input_required");
    const ack = await taskRpc(admin.token, "tasks/cancel", { taskId });
    expect(ack.result).toMatchObject({ resultType: "complete" });
    const cancelled = await waitForTask(admin, taskId, "cancelled");
    expect(cancelled.statusMessage).toMatch(/Cancelled by the user who started it/);
    await vi.waitFor(async () => {
      const instance = await env.SALES_REPORT.get(taskId).then((i) => i.status());
      expect(instance.status).toBe("terminated");
    }, { timeout: 10_000, interval: 200 });
  }, 60_000);

  it("a finished task can't be cancelled, and cancel_sales_report says so too", async () => {
    const taskId = await startTask(admin, { from_month: "2026-01", to_month: "2026-02" });
    await waitForTask(admin, taskId, "completed");
    const reply = await taskRpc(admin.token, "tasks/cancel", { taskId });
    expect(reply.error?.code).toBe(-32602);
    expect(reply.error?.message).toMatch(/already finished/);
    const tool = await callTool(admin.token, "cancel_sales_report", { report_id: taskId });
    expect(tool.result.isError).toBe(true);
    expect((await getTask(admin, taskId)).result.status).toBe("completed");
  }, 60_000);

  it("cancel_sales_report stops a running report for clients without Tasks", async () => {
    const started = await callTool(admin.token, "generate_sales_report", { from_month: "2025-01", to_month: "2026-06" });
    const reportId = started.result.structuredContent.report_id;
    const cancelled = await callTool(admin.token, "cancel_sales_report", { report_id: reportId });
    expect(cancelled.result.structuredContent).toMatchObject({ state: "cancelled", reason: "Cancelled by the user who started it." });
  }, 60_000);
});

// Audit fix E: a cancellation was recorded in Neon, then the Workflow was
// terminated "best effort" (a failure swallowed). If terminate failed or raced,
// the run went on, saved its result, and the cancelled task turned "completed".
describe("cancellation is the database's decision, whatever the Workflow does", () => {
  let admin: Connection;
  let ctx: { orgId: string; tier: "shared" | "dedicated"; database: string };
  const period = { first: "2026-01", count: 2 };
  const results = async (orgId: string, reportId: string) =>
    (await sqlAs<{ n: number }>("owner", orgId, "SELECT count(*)::int AS n FROM report_results WHERE org_id = $1 AND report_id = $2", [orgId, reportId]))[0].n;

  beforeAll(async () => {
    admin = await connect({ email: uniqueEmail("cancel-race"), name: "Race Admin", signUp: true });
    await loadFixture(admin.orgId);
    ctx = { orgId: admin.orgId, ...(await placementOf(admin.orgId)) } as typeof ctx;
  });

  it("terminate() fails, the run goes on anyway: it reads nothing more, never saves, and the task stays cancelled", async () => {
    const taskId = await startTask(admin, { from_month: "2025-01", to_month: "2026-06" });
    await waitForTask(admin, taskId, "input_required");
    // tasks/cancel records the cancellation, but the Workflow is NOT stopped
    // (as if terminate() had failed): the cancellation row alone, then the run is woken.
    await cancelReport(ctx, taskId, "Cancelled by the user who started it.", admin.userId);
    await sqlAs("owner", admin.orgId, "INSERT INTO report_confirmations (org_id, report_id, answer, answered_by) VALUES ($1, $2, 'confirmed', $3)", [admin.orgId, taskId, admin.userId]);
    await env.SALES_REPORT.get(taskId).then((i) => i.sendEvent({ type: CONFIRM_EVENT, payload: { requestId: "test" } }));
    await vi.waitFor(async () => {
      const instance = await env.SALES_REPORT.get(taskId).then((i) => i.status());
      expect(["complete", "errored"]).toContain(instance.status);
    }, { timeout: 40_000, interval: 300 });
    expect(await results(admin.orgId, taskId)).toBe(0);
    expect(await monthsRead(admin.orgId, taskId)).toBe(0);
    expect((await getTask(admin, taskId)).result.status).toBe("cancelled");
  }, 60_000);

  it("cancel first, then the save: the save is refused", { timeout: 30_000 }, async () => {
    const reportId = crypto.randomUUID();
    await recordReport({ ...ctx, userId: admin.userId }, reportId, period);
    const pages = [await readMonth(ctx, reportId, period, 0), await readMonth(ctx, reportId, period, 1)];
    await cancelReport(ctx, reportId, "Cancelled by a company admin.", admin.userId);
    await expect(readMonth(ctx, reportId, period, 0)).rejects.toThrow(/cancelled/i);
    expect(await saveReport(ctx, reportId, buildSummary(period, pages))).toMatchObject({ saved: false });
    expect(await results(admin.orgId, reportId)).toBe(0);
  });

  it("save first, then the cancel: the cancel is refused and the report stays finished", { timeout: 30_000 }, async () => {
    const reportId = crypto.randomUUID();
    await recordReport({ ...ctx, userId: admin.userId }, reportId, period);
    const pages = [await readMonth(ctx, reportId, period, 0), await readMonth(ctx, reportId, period, 1)];
    expect(await saveReport(ctx, reportId, buildSummary(period, pages))).toMatchObject({ saved: true });
    expect(await cancelReport(ctx, reportId, "Cancelled by a company admin.", admin.userId)).toMatchObject({ cancelled: false });
    const record = await findReport(ctx, reportId);
    expect(record?.cancellation).toBeNull();
    expect(record?.summary).not.toBeNull();
  });

  it("cancel and save at the same moment: exactly one wins, never both", async () => {
    for (let i = 0; i < 5; i++) {
      const reportId = crypto.randomUUID();
      await recordReport({ ...ctx, userId: admin.userId }, reportId, period);
      const pages = [await readMonth(ctx, reportId, period, 0), await readMonth(ctx, reportId, period, 1)];
      await Promise.all([saveReport(ctx, reportId, buildSummary(period, pages)), cancelReport(ctx, reportId, "Cancelled by a company admin.", admin.userId)]);
      const record = await findReport(ctx, reportId);
      expect((record?.summary ? 1 : 0) + (record?.cancellation ? 1 : 0)).toBe(1);
    }
  }, 60_000);
});

describe("tenant isolation", () => {
  it("a task ID from another company is refused by tasks/get, tasks/update and tasks/cancel, and the task is untouched", async () => {
    const a = await connect({ email: uniqueEmail("task-a"), name: "A", signUp: true });
    await loadFixture(a.orgId);
    const b = await connect({ email: uniqueEmail("task-b"), name: "B", signUp: true });
    const taskId = await startTask(a, { from_month: "2025-01", to_month: "2026-06" });
    await waitForTask(a, taskId, "input_required");

    const attempts = [
      ["tasks/get", { taskId }],
      ["tasks/update", { taskId, inputResponses: { confirm_size: { action: "accept", content: { confirm: true } } } }],
      ["tasks/cancel", { taskId }],
    ] as const;
    for (const [method, params] of attempts) {
      const reply = await taskRpc(b.token, method, params);
      expect(reply.error, method).toMatchObject({ code: -32602, message: "Task not found." });
    }
    // The demo company's report, a malformed ID and a made-up one all look the same.
    for (const id of ["00000000-0000-4000-8000-00000000d4e1", "not-a-task", crypto.randomUUID()]) {
      expect((await taskRpc(b.token, "tasks/get", { taskId: id })).error).toMatchObject({ code: -32602, message: "Task not found." });
    }
    // A's task still waits for A's answer: B's "yes" and B's cancel did nothing.
    expect((await getTask(a, taskId)).result.status).toBe("input_required");
    expect((await env.SALES_REPORT.get(taskId).then((i) => i.status())).status).not.toBe("terminated");
  }, 60_000);
});
