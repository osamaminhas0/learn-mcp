import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { buildSummary, monthsOf, readMonth, recordReport, stepCount, yearPeriod, type MonthPage } from "../src/reports";

const STEP_COUNT = stepCount(12);
import { placementOf } from "../src/placement";
import { loadFixture, sqlAs } from "./db";
import { callTool, connect, db, uniqueEmail, type Connection } from "./helpers";

// Step 13: the sales report Workflow, driven through its plain tools, running
// for real in the local Workers runtime (Workflows included).
//
// The fixture company has January 230 and February 300 (total 530); Rice 280
// and Tea 250; Asim 330 and Bina 200 (test/db.ts).

const DEMO_REPORT = "00000000-0000-4000-8000-00000000d4e0";

const statusOf = async (who: Connection, reportId: string) =>
  (await callTool(who.token, "get_report_status", { report_id: reportId })).result;

/** Polls get_report_status until `state` (the Workflow runs in the background). */
async function waitForState(who: Connection, reportId: string, state: string) {
  let last: { state: string } | undefined;
  await vi.waitFor(
    async () => {
      last = (await statusOf(who, reportId)).structuredContent;
      expect(last?.state).toBe(state);
    },
    { timeout: 40_000, interval: 300 },
  );
  return last as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- the tool's structured result
}

async function startReport(who: Connection, year = 2026): Promise<string> {
  const started = await callTool(who.token, "start_sales_report", { year });
  expect(started.result.isError, JSON.stringify(started.result)).toBeFalsy();
  expect(started.result.structuredContent).toMatchObject({ year, steps_total: STEP_COUNT });
  return started.result.structuredContent.report_id;
}

const setRole = (who: Connection, role: string) =>
  db().prepare("UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?").bind(role, who.userId, who.orgId).run();

/** Adds an existing user to another company, as a plain member. */
async function addMember(who: Connection, orgId: string) {
  await db()
    .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), orgId, who.userId, new Date().toISOString())
    .run();
}

describe("buildSummary", () => {
  it("adds the month pages into totals, months and top lists", () => {
    const empty = (month: string): MonthPage => ({ month, orders: 0, units: 0, revenue: 0, products: [], customers: [], cut: false });
    const pages = monthsOf(yearPeriod(2026)).map(empty);
    pages[0] = { ...pages[0], orders: 1, units: 3, revenue: 230, products: [{ name: "Rice", orders: 1, units: 2, revenue: 180 }, { name: "Tea", orders: 1, units: 1, revenue: 50 }], customers: [{ name: "Asim", orders: 1, units: 3, revenue: 230 }] };
    pages[1] = { ...pages[1], orders: 2, units: 5, revenue: 300, products: [{ name: "Tea", orders: 1, units: 4, revenue: 200 }, { name: "Rice", orders: 1, units: 1, revenue: 100 }], customers: [{ name: "Bina", orders: 1, units: 4, revenue: 200 }, { name: "Asim", orders: 1, units: 1, revenue: 100 }] };
    const summary = buildSummary(yearPeriod(2026), pages);
    expect(summary).toMatchObject({ from_month: "2026-01", to_month: "2026-12", months: 12 });
    expect(summary.totals).toEqual({ orders: 3, units: 8, revenue: 530 });
    expect(summary.best_month).toBe("2026-02");
    expect(summary.top_products).toEqual([{ name: "Rice", units: 3, revenue: 280 }, { name: "Tea", units: 5, revenue: 250 }]);
    expect(summary.top_customers).toEqual([{ name: "Asim", orders: 2, revenue: 330 }, { name: "Bina", orders: 1, revenue: 200 }]);
    expect(summary.by_month).toHaveLength(12);
    expect(summary.partial).toBe(false);
  });
});

// Audit fix F: the month pages keep customers apart by ID, but the summary
// added them up by NAME, so two different customers both called "Ali Traders"
// became one, and a renamed customer could be split in two.
describe("buildSummary keeps customers apart by their ID, not their name", () => {
  const empty = (month: string): MonthPage => ({ month, orders: 0, units: 0, revenue: 0, products: [], customers: [], cut: false });

  it("two customers with the same name, in different months, stay two customers", () => {
    const pages = monthsOf({ first: "2026-01", count: 2 }).map(empty);
    pages[0] = { ...pages[0], orders: 1, units: 1, revenue: 100, customers: [{ id: 1, name: "Ali Traders", orders: 1, units: 1, revenue: 100 }] };
    pages[1] = { ...pages[1], orders: 1, units: 2, revenue: 300, customers: [{ id: 2, name: "Ali Traders", orders: 1, units: 2, revenue: 300 }] };
    const summary = buildSummary({ first: "2026-01", count: 2 }, pages);
    expect(summary.top_customers).toEqual([
      { name: "Ali Traders", orders: 1, revenue: 300 },
      { name: "Ali Traders", orders: 1, revenue: 100 },
    ]);
  });

  it("a customer renamed between months is counted once, under the newest name", () => {
    const pages = monthsOf({ first: "2026-01", count: 2 }).map(empty);
    pages[0] = { ...pages[0], orders: 1, units: 1, revenue: 100, customers: [{ id: 7, name: "Old Name Store", orders: 1, units: 1, revenue: 100 }] };
    pages[1] = { ...pages[1], orders: 1, units: 1, revenue: 50, customers: [{ id: 7, name: "New Name Store", orders: 1, units: 1, revenue: 50 }] };
    expect(buildSummary({ first: "2026-01", count: 2 }, pages).top_customers).toEqual([{ name: "New Name Store", orders: 2, revenue: 150 }]);
  });

  it("end to end: two same-name customers of one company get separate totals in a saved report", async () => {
    const owner = await connect({ email: uniqueEmail("same-name"), name: "Same Name", signUp: true });
    await loadFixture(owner.orgId);
    const ctx = { orgId: owner.orgId, ...(await placementOf(owner.orgId)) };
    await sqlAs("owner", owner.orgId, "UPDATE customers SET name = 'Ali Traders' WHERE org_id = $1", [owner.orgId]);
    const reportId = crypto.randomUUID();
    const period = { first: "2026-01", count: 2 };
    await recordReport({ ...ctx, userId: owner.userId }, reportId, period);
    const pages = [await readMonth(ctx, reportId, period, 0), await readMonth(ctx, reportId, period, 1)];
    const customers = buildSummary(period, pages).top_customers;
    const distinct = (await sqlAs<{ n: number }>("owner", owner.orgId,
      `SELECT count(DISTINCT o.customer_id)::int AS n FROM orders o WHERE o.org_id = $1 AND o.order_date >= '2026-01-01' AND o.order_date < '2026-03-01'`, [owner.orgId]))[0].n;
    expect(distinct).toBeGreaterThan(1);
    expect(customers).toHaveLength(distinct);
    expect(customers.every((c) => c.name === "Ali Traders")).toBe(true);
  }, 30_000);
});

describe("the report Workflow, end to end", () => {
  let admin: Connection;

  beforeAll(async () => {
    admin = await connect({ email: uniqueEmail("report-admin"), name: "Report Admin", signUp: true });
    await loadFixture(admin.orgId);
  });

  it("starts, reads 12 months, saves, waits for approval, then publishes", async () => {
    const reportId = await startReport(admin);
    const waiting = await waitForState(admin, reportId, "waiting_for_approval");
    expect(waiting.report.totals).toEqual({ orders: 3, units: 8, revenue: 530 });
    expect(waiting.report.top_customers[0]).toEqual({ name: "Asim", orders: 2, revenue: 330 });
    expect(waiting.steps_done).toBe(13); // 12 months + save

    const approved = await callTool(admin.token, "approve_report", { report_id: reportId });
    expect(approved.result.structuredContent).toEqual({ report_id: reportId, approval_sent: true });
    expect((await statusOf(admin, reportId)).structuredContent.state).toBe("publishing");

    const published = await waitForState(admin, reportId, "published");
    expect(published.steps_done).toBe(STEP_COUNT);
    // The decision is in Neon, owned by the company, naming the approver.
    const [row] = await sqlAs<{ decision: string; decided_by: string }>("owner", admin.orgId, "SELECT decision, decided_by FROM report_decisions WHERE org_id = $1 AND report_id = $2", [admin.orgId, reportId]);
    expect(row).toEqual({ decision: "published", decided_by: admin.userId });
    // A published report can't be approved again.
    const again = await callTool(admin.token, "approve_report", { report_id: reportId });
    expect(again.result.isError).toBe(true);
    expect(again.result.content[0].text).toMatch(/its state is 'published'/);
  }, 60_000);

  it("a year with no orders still finishes, with zero totals", async () => {
    const reportId = await startReport(admin, 2019);
    const waiting = await waitForState(admin, reportId, "waiting_for_approval");
    expect(waiting.report).toMatchObject({ totals: { orders: 0, units: 0, revenue: 0 }, best_month: null, top_products: [] });
  }, 60_000);

  it("refuses a year in the future", async () => {
    const reply = await callTool(admin.token, "start_sales_report", { year: new Date().getUTCFullYear() + 1 });
    expect(reply.error ?? reply.result.isError).toBeTruthy();
  });

  it("a member may start and read a report, but only an admin may approve it", async () => {
    const member = await connect({ email: uniqueEmail("report-member"), name: "Member", signUp: true });
    await addMember(member, admin.orgId);
    const asMember = await connect({ email: member.email, pickOrgId: admin.orgId });
    expect(asMember.orgId).toBe(admin.orgId);
    const reportId = await startReport(asMember);
    await waitForState(asMember, reportId, "waiting_for_approval");
    const refused = await callTool(asMember.token, "approve_report", { report_id: reportId });
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0].text).toMatch(/Forbidden \(403\): only company admins can approve sales reports/);
    // Still waiting: nothing was sent.
    expect((await statusOf(asMember, reportId)).structuredContent.state).toBe("waiting_for_approval");
  }, 60_000);
});

describe("authority at run time", () => {
  it("an approver demoted between approval and publish: the report is refused, not published", async () => {
    const admin = await connect({ email: uniqueEmail("demoted"), name: "Soon Demoted", signUp: true });
    await loadFixture(admin.orgId);
    const reportId = await startReport(admin);
    await waitForState(admin, reportId, "waiting_for_approval");

    // Approved while still an admin (approve_report checks that)...
    const approved = await callTool(admin.token, "approve_report", { report_id: reportId });
    expect(approved.result.structuredContent).toMatchObject({ approval_sent: true });
    // ...then demoted during the cool-off, before the publish step runs.
    await setRole(admin, "member");

    const refused = await waitForState(admin, reportId, "refused");
    expect(refused.reason).toBe("Not published: the approver is no longer an admin of the company.");
    const rows = await sqlAs<{ decision: string }>("owner", admin.orgId, "SELECT decision FROM report_decisions WHERE org_id = $1 AND report_id = $2", [admin.orgId, reportId]);
    expect(rows).toEqual([{ decision: "refused" }]);
  }, 60_000);

  it("a starter removed from the company before publishing: refused too", async () => {
    const admin = await connect({ email: uniqueEmail("approver"), name: "Approver", signUp: true });
    await loadFixture(admin.orgId);
    const starter = await connect({ email: uniqueEmail("starter"), name: "Starter", signUp: true });
    await addMember(starter, admin.orgId);
    const asStarter = await connect({ email: starter.email, pickOrgId: admin.orgId });
    const reportId = await startReport(asStarter);
    await waitForState(admin, reportId, "waiting_for_approval");

    await db().prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(starter.userId, admin.orgId).run();
    await callTool(admin.token, "approve_report", { report_id: reportId });
    const refused = await waitForState(admin, reportId, "refused");
    expect(refused.reason).toBe("Not published: the user who started this report is no longer a member of the company.");
  }, 60_000);
});

describe("tenant isolation", () => {
  it("another company's report is 'not found' for status and for approval, and its run is untouched", async () => {
    const a = await connect({ email: uniqueEmail("report-a"), name: "A", signUp: true });
    await loadFixture(a.orgId);
    const b = await connect({ email: uniqueEmail("report-b"), name: "B", signUp: true });
    const reportId = await startReport(a);
    await waitForState(a, reportId, "waiting_for_approval");

    for (const tool of ["get_report_status", "approve_report"]) {
      const peek = await callTool(b.token, tool, { report_id: reportId });
      expect(peek.result.isError).toBe(true);
      expect(peek.result.content[0].text).toBe("No report with that ID in your company. Check the report_id that generate_sales_report or start_sales_report returned.");
      // The demo company's report, by its exact ID, is just as invisible.
      const demo = await callTool(b.token, tool, { report_id: DEMO_REPORT });
      expect(demo.result.content[0].text).toBe(peek.result.content[0].text);
    }
    // B's approval attempt sent nothing: A's report is still waiting.
    expect((await statusOf(a, reportId)).structuredContent.state).toBe("waiting_for_approval");
  }, 60_000);

  it("every run carries the tenant envelope, and its report is owned by the starter's company", async () => {
    const a = await connect({ email: uniqueEmail("report-env"), name: "Env", signUp: true });
    await using introspector = await introspectWorkflow(env.SALES_REPORT);
    const reportId = await startReport(a);
    const [instance] = await introspector.get();
    expect(instance).toBeTruthy();
    await instance.waitForStepResult({ name: "save report" });
    const status = await env.SALES_REPORT.get(reportId).then((i) => i.status());
    expect(["running", "waiting"]).toContain(status.status);
    const [row] = await sqlAs<{ started_by: string }>("owner", a.orgId, "SELECT started_by FROM sales_reports WHERE org_id = $1 AND report_id = $2", [a.orgId, reportId]);
    expect(row.started_by).toBe(a.userId);
  }, 60_000);
});

describe("durability", () => {
  it("a failed step is retried, and the run still finishes with the right numbers", async () => {
    const a = await connect({ email: uniqueEmail("retry"), name: "Retry", signUp: true });
    await loadFixture(a.orgId);
    await using introspector = await introspectWorkflow(env.SALES_REPORT);
    await introspector.modifyAll(async (m) => {
      await m.disableRetryDelays();
      // February's page fails twice (as if Neon were briefly unreachable), then works.
      await m.mockStepError({ name: "read month 2026-02" }, new Error("simulated database outage"), 2);
    });
    const reportId = await startReport(a);
    const waiting = await waitForState(a, reportId, "waiting_for_approval");
    expect(waiting.report.totals.revenue).toBe(530);
    expect(waiting.report.by_month[1]).toEqual({ month: "2026-02", orders: 2, units: 5, revenue: 300 });
  }, 60_000);

  it("a report nobody approves in time expires", async () => {
    const a = await connect({ email: uniqueEmail("expire"), name: "Expire", signUp: true });
    await using introspector = await introspectWorkflow(env.SALES_REPORT);
    await introspector.modifyAll(async (m) => {
      await m.forceEventTimeout({ name: "wait for approval" });
    });
    const reportId = await startReport(a);
    const expired = await waitForState(a, reportId, "expired");
    expect(expired.reason).toMatch(/No company admin approved the report within 7 days/);
  }, 60_000);
});
