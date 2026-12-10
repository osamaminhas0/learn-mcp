import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { poRunId, startPoRun, type PoRunOutput } from "../src/po-workflow";
import { loadFixture, sqlAs } from "./db";
import { callTool, connect, db, uniqueEmail, type Connection } from "./helpers";

// The PO approval Workflow (src/po-workflow.ts), run for real in the Workers
// runtime. The tests change only time (sleeps skipped, a wait timed out) and
// inject failures; every decision is the run's own, read from Neon and D1.
// Each test has its own company, because some demote or remove its manager.

vi.setConfig({ testTimeout: 60_000 });

async function company(prefix: string): Promise<Connection> {
  const manager = await connect({ email: uniqueEmail(prefix), name: "PO Manager", signUp: true });
  await loadFixture(manager.orgId);
  return manager;
}

/** A pending PO for 40 bags of rice from Karachi Grains (total 46,000). */
async function newPo(c: Connection, quantity = 40): Promise<string> {
  const reply = await callTool(c.token, "create_purchase_order", { supplier: "Karachi Grains", lines: [{ sku: "RICE-5KG", quantity }], note: "Gate 2, please" });
  return reply.result.structuredContent.po.ref;
}

const statusOf = async (c: Connection, ref: string) => (await callTool(c.token, "get_purchase_order", { ref })).result.structuredContent;

const outbox = (c: Connection, ref: string) =>
  sqlAs<{ supplier_email: string; subject: string; body: string }>(
    "owner",
    c.orgId,
    "SELECT b.supplier_email, b.subject, b.body FROM supplier_outbox b JOIN purchase_orders o ON o.org_id = b.org_id AND o.id = b.po_id WHERE b.org_id = $1 AND o.ref = $2",
    [c.orgId, ref],
  );

const auditRows = (c: Connection, tool: string) =>
  sqlAs<{ actor: string; outcome: string }>("owner", c.orgId, "SELECT actor, outcome FROM audit_log WHERE org_id = $1 AND tool = $2 ORDER BY id", [c.orgId, tool]);

describe("the PO approval Workflow", () => {
  it("sends an approved order to the supplier, then ends when the delivery is confirmed", async () => {
    const m = await company("wf-happy");
    const ref = await newPo(m);
    await using run = await introspectWorkflowInstance(env.PO_APPROVAL, poRunId(m.orgId, ref));
    await run.modify(async (mod) => mod.disableSleeps());

    const approved = await callTool(m.token, "approve_purchase_order", { ref });
    expect(approved.result.content[0].text).toMatch(/sent to the supplier in about a minute/);
    expect(await run.waitForStepResult({ name: "send to supplier" })).toMatchObject({ sent: true, status: "sent" });

    const po = await statusOf(m, ref);
    expect(po.status).toBe("sent");
    expect(po.history.map((h: { status: string; by_service: boolean }) => [h.status, h.by_service])).toEqual([
      ["pending_approval", false],
      ["approved", false],
      ["sent", true],
    ]);
    const [mail] = await outbox(m, ref);
    expect(mail.supplier_email).toBe("orders@karachi-grains.example");
    expect(mail.subject).toBe(`Purchase order ${ref}`);
    expect(mail.body).toContain("40 x RICE-5KG Basmati rice 5 kg at 1150");
    expect(mail.body).toContain("Total 46000");
    // Sending acted for the approver, and the audit log says so.
    expect(await auditRows(m, "po_workflow_send")).toEqual([{ actor: m.userId, outcome: "ok" }]);

    const delivered = await callTool(m.token, "confirm_delivery", { ref });
    expect(delivered.result.structuredContent.changed).toBe(true);
    await run.waitForStatus("complete");
    expect((await run.getOutput()) as PoRunOutput).toEqual({ ref, outcome: "received", reminders: 0, reason: null });
  });

  it("approving twice starts one run", async () => {
    const m = await company("wf-twice");
    const ref = await newPo(m);
    await using run = await introspectWorkflowInstance(env.PO_APPROVAL, poRunId(m.orgId, ref));
    await run.modify(async (mod) => mod.disableSleeps());
    await callTool(m.token, "approve_purchase_order", { ref });
    const again = await callTool(m.token, "approve_purchase_order", { ref });
    // Approved and maybe already sent (the cool-off is skipped here): either way, nothing new.
    expect(again.result.structuredContent.changed).toBe(false);
    expect(again.result.content[0].text).toMatch(/already approved; nothing changed\. It (is on its way to the supplier|has already been sent)\./);
    await run.waitForStepResult({ name: "send to supplier" });
    expect(await outbox(m, ref)).toHaveLength(1);
  });

  it("a failing send step is retried, and the order is still sent exactly once", async () => {
    const m = await company("wf-retry");
    const ref = await newPo(m);
    await using run = await introspectWorkflowInstance(env.PO_APPROVAL, poRunId(m.orgId, ref));
    await run.modify(async (mod) => {
      await mod.disableSleeps();
      await mod.disableRetryDelays();
      await mod.mockStepError({ name: "send to supplier" }, new Error("simulated database outage"), 2);
    });
    await callTool(m.token, "approve_purchase_order", { ref });
    expect(await run.waitForStepResult({ name: "send to supplier" })).toMatchObject({ sent: true });
    expect(await outbox(m, ref)).toHaveLength(1);
    expect((await statusOf(m, ref)).status).toBe("sent");
  });
});

// Authority at run time: the send step re-reads the approver's role in D1 right
// before it writes. The first attempt fails (an injected error), and the retry
// comes 5 seconds later: the role change happens in between, for real.
describe("authority at run time", () => {
  async function approveThenChange(prefix: string, change: (m: Connection) => Promise<void>) {
    const m = await company(prefix);
    const ref = await newPo(m);
    await using run = await introspectWorkflowInstance(env.PO_APPROVAL, poRunId(m.orgId, ref));
    await run.modify(async (mod) => {
      await mod.disableSleeps();
      await mod.mockStepError({ name: "send to supplier" }, new Error("held for the test"), 1);
    });
    await callTool(m.token, "approve_purchase_order", { ref });
    await change(m);
    await run.waitForStatus("complete");
    return { m, ref, output: (await run.getOutput()) as PoRunOutput };
  }

  it("a manager demoted after approving: the order is not sent, and is cancelled with the reason", async () => {
    const { m, ref, output } = await approveThenChange("wf-demoted", async (m) => {
      await db().prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(m.userId, m.orgId).run();
    });
    expect(output).toMatchObject({ outcome: "refused", reason: "Not sent: the person who approved it is no longer a manager." });
    expect(await outbox(m, ref)).toEqual([]);
    const events = await sqlAs<{ status: string; actor: string; note: string | null }>(
      "owner",
      m.orgId,
      "SELECT e.status, e.actor, e.note FROM purchase_order_events e JOIN purchase_orders o ON o.org_id = e.org_id AND o.id = e.po_id WHERE e.org_id = $1 AND o.ref = $2 ORDER BY e.id",
      [m.orgId, ref],
    );
    expect(events.map((e) => e.status)).toEqual(["pending_approval", "approved", "cancelled"]);
    expect(events[2]).toMatchObject({ actor: "service:po-workflow", note: output.reason });
    expect(await auditRows(m, "po_workflow_send")).toEqual([{ actor: "service:po-workflow", outcome: "forbidden" }]);
  });

  it("a manager removed after approving: the order is not sent", async () => {
    const { m, ref, output } = await approveThenChange("wf-removed", async (m) => {
      await db().prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(m.userId, m.orgId).run();
    });
    expect(output).toMatchObject({ outcome: "refused", reason: "Not sent: the manager who approved it is no longer a member of the company." });
    expect(await outbox(m, ref)).toEqual([]);
    const [last] = await sqlAs<{ status: string }>(
      "owner",
      m.orgId,
      "SELECT s.status FROM purchase_order_status s JOIN purchase_orders o ON o.org_id = s.org_id AND o.id = s.po_id WHERE s.org_id = $1 AND o.ref = $2",
      [m.orgId, ref],
    );
    expect(last.status).toBe("cancelled");
  });

  it("an order cancelled after approval but before sending is not sent", async () => {
    const { m, ref, output } = await approveThenChange("wf-cancelled", async (m) => {
      await callTool(m.token, "cancel_purchase_order", { ref: await lastRef(m), reason: "approved by mistake" });
    });
    expect(output).toMatchObject({ outcome: "cancelled", reason: "Not sent: the order was already cancelled." });
    expect(await outbox(m, ref)).toEqual([]);
  });
});

/** The company's newest PO (the test's helper above made it). */
async function lastRef(m: Connection): Promise<string> {
  const [row] = await sqlAs<{ ref: string }>("owner", m.orgId, "SELECT ref FROM purchase_orders WHERE org_id = $1 ORDER BY id DESC LIMIT 1", [m.orgId]);
  return row.ref;
}

describe("late deliveries", () => {
  it("records a reminder each time the wait runs out, as the service identity, until the delivery arrives", async () => {
    const m = await company("wf-late");
    const ref = await newPo(m);
    await using run = await introspectWorkflowInstance(env.PO_APPROVAL, poRunId(m.orgId, ref));
    await run.modify(async (mod) => {
      await mod.disableSleeps();
      await mod.forceEventTimeout({ name: "wait for delivery 1" });
      await mod.forceEventTimeout({ name: "wait for delivery 2" });
    });
    await callTool(m.token, "approve_purchase_order", { ref });
    // The first wait is the supplier's 3 days plus the company's 3 grace days.
    expect(await run.waitForStepResult({ name: "read the delivery timing" })).toEqual({ lead: 3, every: 3 });
    expect(await run.waitForStepResult({ name: "send reminder 2" })).toMatchObject({ recorded: true });

    expect((await statusOf(m, ref)).reminders_sent).toBe(2);
    expect(await auditRows(m, "po_workflow_remind")).toEqual([
      { actor: "service:po-workflow", outcome: "ok" },
      { actor: "service:po-workflow", outcome: "ok" },
    ]);

    await callTool(m.token, "confirm_delivery", { ref });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ ref, outcome: "received", reminders: 2, reason: null });
  });
});

describe("approving again restarts a run that failed for good", () => {
  // A stand-in Workflow binding: get() finds a run with the given status.
  function fakeBinding(status: InstanceStatus["status"] | "missing") {
    const calls = { restarted: 0, created: 0 };
    const binding = {
      get: async () => {
        if (status === "missing") throw new Error("instance.not_found");
        return { status: async () => ({ status }), restart: async () => void calls.restarted++ } as unknown as WorkflowInstance;
      },
      create: async () => {
        calls.created++;
        return {} as WorkflowInstance;
      },
    };
    return { binding, calls };
  }
  const envelope = { orgId: "org-test", userId: "user-test", requestId: "req-test" };

  it.each(["errored", "terminated"] as const)("a %s run is restarted, so the approved PO is still sent", async (status) => {
    const { binding, calls } = fakeBinding(status);
    expect(await startPoRun(envelope, "PO-20261210-AAAAAA", { newApproval: false }, binding)).toBe("started");
    expect(calls).toEqual({ restarted: 1, created: 0 });
  });

  it.each(["running", "waiting", "complete"] as const)("a %s run is left alone", async (status) => {
    const { binding, calls } = fakeBinding(status);
    expect(await startPoRun(envelope, "PO-20261210-AAAAAA", { newApproval: false }, binding)).toBe("running");
    expect(calls).toEqual({ restarted: 0, created: 0 });
  });

  it("a run that was never created is started", async () => {
    const { binding, calls } = fakeBinding("missing");
    expect(await startPoRun(envelope, "PO-20261210-AAAAAA", { newApproval: false }, binding)).toBe("started");
    expect(calls).toEqual({ restarted: 0, created: 1 });
  });
});

describe("the run's input is checked", () => {
  it("a run whose ID doesn't match its PO fails at once, without retrying or touching data", async () => {
    const m = await company("wf-forged");
    const ref = await newPo(m);
    const id = poRunId(m.orgId, "PO-20261210-AAAAAA");
    await using run = await introspectWorkflowInstance(env.PO_APPROVAL, id);
    await env.PO_APPROVAL.create({ id, params: { envelope: { orgId: m.orgId, userId: m.userId, requestId: "test" }, ref } });
    await run.waitForStatus("errored");
    // Workflows reports a NonRetryableError as a termination: no retries were spent on it.
    expect((await run.getError()).message).toMatch(/NonRetryableError/);
    expect((await statusOf(m, ref)).status).toBe("pending_approval");
  });
});
