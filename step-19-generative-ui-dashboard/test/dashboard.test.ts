import { beforeAll, describe, expect, it } from "vitest";
import { resolvePeriod } from "../src/dashboard";
import { loadFixture } from "./db";
import { callTool, connect, uniqueEmail, type Connection } from "./helpers";

// Step 19: the intent-driven dashboard. The periods are worked out by hand; the
// panels are checked against the fixture (test/db.ts):
//   A-1 2026-01-10 Asim (Karachi): 2 Rice at 90 + 1 Tea at 50 = 230
//   A-2 2026-02-05 Asim (Karachi): 1 Rice at 100              = 100
//   A-3 2026-02-20 Bina (Lahore):  4 Tea at 50                = 200

type Panel = Record<string, unknown> & { kind: string };
interface Dashboard {
  title: string;
  period: { preset: string; from: string; to: string; label: string; so_far: boolean };
  previous: { from: string; to: string; label: string } | null;
  data_range: { from: string; to: string } | null;
  panels: Panel[];
}
const panel = (d: Dashboard, kind: string) => d.panels.find((p) => p.kind === kind) as Panel & Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- test lookups

describe("dashboard periods", () => {
  const today = "2026-12-09";

  it("compares month-to-date with the same days of last month", () => {
    const p = resolvePeriod("this_month", today);
    expect(p).toMatchObject({ from: "2026-12-01", to: "2026-12-10", so_far: true, label: "Dec 2026 (so far)" });
    expect(p.previous).toMatchObject({ from: "2026-11-01", to: "2026-11-10" });
  });

  it("uses whole calendar units for past periods", () => {
    expect(resolvePeriod("last_month", today)).toMatchObject({ from: "2026-11-01", to: "2026-12-01", label: "Nov 2026", previous: { from: "2026-10-01", to: "2026-11-01" } });
    expect(resolvePeriod("last_quarter", today)).toMatchObject({ from: "2026-07-01", to: "2026-10-01", label: "Q3 2026", previous: { from: "2026-04-01", to: "2026-07-01" } });
    expect(resolvePeriod("last_year", today)).toMatchObject({ from: "2025-01-01", to: "2026-01-01", label: "2025", previous: { from: "2024-01-01", to: "2025-01-01" } });
    expect(resolvePeriod("year_to_date", today)).toMatchObject({ from: "2026-01-01", to: "2026-12-10", previous: { from: "2025-01-01", to: "2025-12-10" } });
  });

  it("never runs a shifted period into the next unit (31 days back from March stops at March 1)", () => {
    const p = resolvePeriod("last_month", "2026-04-15"); // March 2026 has 31 days, February 28
    expect(p).toMatchObject({ from: "2026-03-01", to: "2026-04-01" });
    expect(p.previous).toMatchObject({ from: "2026-02-01", to: "2026-03-01" });
  });

  it("compares a custom period with the same number of days just before", () => {
    const p = resolvePeriod("custom", today, { from: "2026-02-01", to: "2026-03-01" });
    expect(p.previous).toMatchObject({ from: "2026-01-04", to: "2026-02-01" });
    expect(p.label).toBe("Feb 2026");
  });

  it("covers the company's own data for all time, with nothing to compare", () => {
    const p = resolvePeriod("all_time", today, {}, { from: "2026-01-10", to: "2026-02-21" });
    expect(p).toMatchObject({ from: "2026-01-10", to: "2026-02-21", previous: null });
  });
});

describe("show_sales_dashboard", () => {
  let ali: Connection;
  let sara: Connection;

  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("dash-ali"), name: "Ali", signUp: true });
    sara = await connect({ email: uniqueEmail("dash-sara"), name: "Sara", signUp: true });
    await loadFixture(ali.orgId);
  });

  const show = async (who: Connection, args: Record<string, unknown>) => {
    const reply = await callTool(who.token, "show_sales_dashboard", args);
    return reply.result as { isError?: boolean; structuredContent: Dashboard; content: { text: string }[] };
  };

  it("fills the panels the model asked for, in its order, from the company's data", async () => {
    const r = await show(ali, { period: "custom", from: "2026-02-01", to: "2026-03-01", panels: ["kpis", "revenue_trend", "top_products", "top_customers", "cities", "recent_orders"], title: "February review" });
    expect(r.isError).toBeFalsy();
    const d = r.structuredContent;
    expect(d.title).toBe("February review");
    expect(d.panels.map((p) => p.kind)).toEqual(["kpis", "revenue_trend", "top_products", "top_customers", "cities", "recent_orders"]);
    expect(d.data_range).toEqual({ from: "2026-01-10", to: "2026-02-21" });

    // February: A-2 (100) and A-3 (200). The previous 28 days (4 Jan to 1 Feb) hold A-1 (230).
    expect(panel(d, "kpis").current).toEqual({ orders: 2, units: 5, revenue: 300, avg_order: 150 });
    expect(panel(d, "kpis").previous).toMatchObject({ orders: 1, revenue: 230 });

    const trend = panel(d, "revenue_trend");
    expect(trend.granularity).toBe("day");
    expect(trend.points).toHaveLength(28); // every day of February, zero-filled
    expect(trend.points[4]).toMatchObject({ label: "5 Feb", current: 100 });
    expect(trend.points[19]).toMatchObject({ label: "20 Feb", current: 200 });
    expect(trend.points.reduce((s: number, p: { current: number }) => s + p.current, 0)).toBe(300);

    expect(panel(d, "top_products").rows.map((x: { name: string; revenue: number }) => [x.name, x.revenue])).toEqual([["Tea", 200], ["Rice", 100]]);
    expect(panel(d, "top_products").rows[0].share).toBeCloseTo(2 / 3, 5);
    expect(panel(d, "top_customers").rows.map((x: { name: string }) => x.name)).toEqual(["Bina", "Asim"]);
    expect(panel(d, "cities").rows.map((x: { name: string; revenue: number }) => [x.name, x.revenue])).toEqual([["Lahore", 200], ["Karachi", 100]]);

    const recent = panel(d, "recent_orders");
    expect(recent.orders.map((o: { order_ref: string }) => o.order_ref)).toEqual(["A-3", "A-2"]);
    expect(recent.threshold).toBe(100_000); // the default settings
    expect(recent.orders.every((o: { large: boolean }) => !o.large)).toBe(true);

    // The text tells the model what is on screen, and marks names people typed as data.
    expect(r.content[0].text).toContain("revenue 300 PKR (+30%)");
    expect(r.content[0].text).toContain("⟦Tea⟧");
  });

  it("totals by month for a long period, and fills the status panels", async () => {
    const r = await show(ali, { period: "custom", from: "2026-01-01", to: "2026-04-01", panels: ["revenue_trend", "target", "draft_order", "imports", "reports"], compare: false });
    const d = r.structuredContent;
    expect(d.previous).toBeNull();
    expect(panel(d, "revenue_trend").granularity).toBe("month");
    expect(panel(d, "revenue_trend").points.map((p: { current: number; previous: number | null }) => [p.current, p.previous])).toEqual([[230, null], [300, null], [0, null]]);
    // March 2026, the month the period ends in: no orders, and no playbook target.
    expect(panel(d, "target")).toMatchObject({ month: "2026-03", target: null, revenue: 0, days_in_month: 31 });
    expect(panel(d, "draft_order")).toMatchObject({ customer_email: null, lines: [] });
    expect(panel(d, "imports").items).toEqual([]);
    expect(panel(d, "reports").items).toEqual([]);
  });

  it("shows the caller's own draft, from their Durable Object", async () => {
    await callTool(ali.token, "add_to_draft", { customer_email: "bina@example.pk", product: "Tea", quantity: 3 });
    const d = (await show(ali, { panels: ["draft_order"] })).structuredContent;
    expect(panel(d, "draft_order")).toMatchObject({ customer_email: "bina@example.pk", lines: [{ product: "Tea", quantity: 3 }] });
    // Another user's dashboard never shows it.
    const other = (await show(sara, { panels: ["draft_order"] })).structuredContent;
    expect(panel(other, "draft_order")).toMatchObject({ customer_email: null, lines: [] });
  });

  it("is scoped to the caller's company: another company sees none of these sales", async () => {
    const d = (await show(sara, { period: "all_time", panels: ["kpis", "top_customers", "recent_orders", "cities"] })).structuredContent;
    expect(d.data_range).toBeNull();
    expect(panel(d, "kpis").current).toMatchObject({ orders: 0, revenue: 0 });
    expect(panel(d, "top_customers").rows).toEqual([]);
    expect(panel(d, "recent_orders").orders).toEqual([]);
    expect(JSON.stringify(d)).not.toMatch(/Asim|Bina|Lahore|A-1/);
  });

  it("refuses inputs that don't make sense, with a reason the model can act on", async () => {
    const dup = await show(ali, { panels: ["kpis", "kpis"] });
    expect(dup.isError).toBe(true);
    expect(dup.content[0].text).toMatch(/only once/);
    const noDates = await show(ali, { period: "custom", panels: ["kpis"] });
    expect(noDates.isError).toBe(true);
    expect(noDates.content[0].text).toMatch(/needs both from and to/);
    const stray = await show(ali, { period: "last_month", from: "2026-01-01", panels: ["kpis"] });
    expect(stray.isError).toBe(true);
    // The schema itself rejects too many panels, unknown panels and markup in the title.
    for (const bad of [
      { panels: ["kpis", "revenue_trend", "top_products", "top_customers", "cities", "recent_orders", "target"] },
      { panels: ["everything"] },
      { panels: ["kpis"], title: "<img src=x onerror=alert(1)>" },
    ]) {
      const reply = await callTool(ali.token, "show_sales_dashboard", bad);
      const failed = reply.error !== undefined || (reply.result as { isError?: boolean }).isError === true;
      expect(failed, JSON.stringify(bad)).toBe(true);
    }
  });
});
