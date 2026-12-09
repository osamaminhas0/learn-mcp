// SAMPLE data for `npm run preview` only: made-up numbers in the shapes the real
// tools return, so the widgets can be looked at without a server. Nothing here
// runs in the Worker, and none of it is a real company's data.

type Args = Record<string, unknown>;
type Result = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

const PRODUCTS = ["Basmati Rice 5kg", "Cooking Oil 5L", "Green Tea 200g", "Sugar 10kg", "Atta 20kg", "Red Chilli 500g", "Lentils 2kg", "Ghee 2.5kg", "Salt 1kg"];
const CUSTOMERS: [string, string][] = [["Hassan Stores", "Karachi"], ["Lahore Mart", "Lahore"], ["Karachi Foods", "Karachi"], ["Faisalabad Fresh", "Faisalabad"], ["Quetta Traders", "Quetta"], ["Multan Wholesale", "Multan"], ["Peshawar Pantry", "Peshawar"], ["Islamabad Grocers", "Islamabad"]];

let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const today = iso(new Date());

function period(preset: string, from?: string, to?: string) {
  const t = day(today);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  const ms = (yy: number, mm: number) => iso(new Date(Date.UTC(yy, mm, 1)));
  const tomorrow = iso(new Date(t.getTime() + 86400000));
  const q = Math.floor(m / 3) * 3;
  switch (preset) {
    case "last_month": return { from: ms(y, m - 1), to: ms(y, m), label: `${MONTHS[(m + 11) % 12]} ${m ? y : y - 1}` };
    case "this_quarter": return { from: ms(y, q), to: tomorrow, label: `Q${q / 3 + 1} ${y} (so far)` };
    case "last_quarter": return { from: ms(y, q - 3), to: ms(y, q), label: `Q${((q / 3 + 3) % 4) + 1} ${q ? y : y - 1}` };
    case "year_to_date": return { from: ms(y, 0), to: tomorrow, label: `${y} (so far)` };
    case "last_12_months": return { from: ms(y, m - 11), to: tomorrow, label: "Last 12 months" };
    case "all_time": return { from: "2025-01-04", to: tomorrow, label: "All time" };
    case "custom": return { from: from!, to: to!, label: `${from} to ${to}` };
    default: return { from: ms(y, m), to: tomorrow, label: `${MONTHS[m]} ${y} (so far)` };
  }
}

function dashboard(args: Args): Result {
  seed = 7 + String(args.period ?? "").length * 13;
  const p = period(String(args.period ?? "this_month"), args.from as string, args.to as string);
  const days = Math.max(1, Math.round((day(p.to).getTime() - day(p.from).getTime()) / 86400000));
  const unit = days <= 62 ? "day" : "month";
  const steps = unit === "day" ? days : Math.min(36, Math.ceil(days / 30.4));
  const points = Array.from({ length: steps }, (_, i) => {
    const d = new Date(day(p.from).getTime() + (unit === "day" ? i * 86400000 : 0));
    if (unit === "month") d.setUTCMonth(d.getUTCMonth() + i);
    const base = unit === "day" ? 42000 : 1_150_000;
    const current = Math.round(base * (0.55 + rand() * 0.9) * (1 + i / steps / 3));
    return { label: unit === "day" ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` : `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`, current, previous: args.compare === false ? null : Math.round(current * (0.7 + rand() * 0.45)) };
  });
  const revenue = points.reduce((s, x) => s + x.current, 0);
  const orders = Math.max(1, Math.round(revenue / 28700));
  const prevRevenue = points.reduce((s, x) => s + (x.previous ?? 0), 0);
  const rank = (names: string[]) => {
    const w = names.map((_, i) => 1 / (i + 1.4) + rand() * 0.05);
    const sum = w.reduce((a, b) => a + b, 0);
    return names.slice(0, 8).map((name, i) => ({ name, orders: Math.round((orders * w[i]) / sum) + 1, units: Math.round((orders * w[i] * 9) / sum), revenue: Math.round((revenue * w[i]) / sum), share: w[i] / sum }));
  };
  const panels = (args.panels as string[]).map((kind) => {
    switch (kind) {
      case "kpis": return { kind, current: { orders, units: orders * 9, revenue, avg_order: revenue / orders }, previous: args.compare === false ? null : { orders: Math.round(orders * 0.88), units: orders * 8, revenue: prevRevenue, avg_order: prevRevenue / Math.round(orders * 0.88) }, sparkline: points.map((x) => x.current) };
      case "revenue_trend": return { kind, granularity: unit, points };
      case "top_products": return { kind, rows: rank(PRODUCTS), total_revenue: revenue, more: 1 };
      case "top_customers": return { kind, rows: rank(CUSTOMERS.map((c) => c[0])), total_revenue: revenue, more: 0 };
      case "cities": return { kind, rows: rank(["Karachi", "Lahore", "Faisalabad", "Islamabad", "Multan", "Quetta"]), total_revenue: revenue, more: 0 };
      case "recent_orders": return {
        kind, threshold: 100000, matching: { orders, revenue },
        orders: Array.from({ length: 8 }, (_, i) => {
          const [customer, city] = CUSTOMERS[i % CUSTOMERS.length];
          const total = Math.round(9000 + rand() * (i % 3 === 0 ? 160000 : 60000));
          return { order_ref: `SO-20261209-${"K7Q2XDMNPR".slice(i, i + 6).padEnd(6, "Z")}`, order_date: iso(new Date(day(p.to).getTime() - (i + 1) * 86400000)), customer, city, lines: 1 + (i % 4), units: 3 + i * 2, total, large: total >= 100000 };
        }),
      };
      case "target": return { kind, month: today.slice(0, 7), target: 1_400_000, revenue: Math.round(revenue * 0.9), percent: (revenue * 0.9) / 1_400_000, days_elapsed: day(today).getUTCDate(), days_in_month: 31, projected: Math.round(((revenue * 0.9) / day(today).getUTCDate()) * 31) };
      case "draft_order": return { kind, customer_email: "orders@lahoremart.pk", lines: [{ product: "Basmati Rice 5kg", quantity: 12 }, { product: "Cooking Oil 5L", quantity: 6 }], updated_at: new Date(Date.now() - 7 * 60000).toISOString() };
      case "imports": return { kind, items: [
        { import_id: "3f9a2c41-0000-4000-8000-000000000001", started_at: new Date(Date.now() - 40000).toISOString(), total: 120, done: 74, failed: 3, refused: 0, waiting: 43, state: "running" },
        { import_id: "8b11e7d0-0000-4000-8000-000000000002", started_at: new Date(Date.now() - 3 * 3600000).toISOString(), total: 50, done: 50, failed: 0, refused: 0, waiting: 0, state: "finished" },
        { import_id: "c2d4aa19-0000-4000-8000-000000000003", started_at: new Date(Date.now() - 26 * 3600000).toISOString(), total: 30, done: 27, failed: 2, refused: 1, waiting: 0, state: "finished" },
      ] };
      case "reports": return { kind, items: [
        { report_id: "r1", from_month: "2026-06", to_month: "2026-11", months: 6, started_at: new Date(Date.now() - 600000).toISOString(), state: "in_progress", steps_done: 4 },
        { report_id: "r2", from_month: "2026-01", to_month: "2026-12", months: 12, started_at: new Date(Date.now() - 86400000).toISOString(), state: "ready_for_approval", steps_done: 15 },
        { report_id: "r3", from_month: "2025-01", to_month: "2025-12", months: 12, started_at: new Date(Date.now() - 5 * 86400000).toISOString(), state: "published", steps_done: 15 },
      ] };
      default: return { kind };
    }
  });
  const structuredContent = {
    title: (args.title as string) ?? `Sales: ${p.label}`,
    period: { preset: args.period ?? "this_month", from: p.from, to: p.to, label: p.label, so_far: p.label.includes("so far") },
    previous: args.compare === false || args.period === "all_time" ? null : { from: p.from, to: p.to, label: "the period before" },
    data_range: { from: "2025-01-04", to: iso(new Date(day(today).getTime() + 86400000)) },
    currency: "PKR",
    panels,
    generated_at: new Date().toISOString(),
  };
  return { content: [{ type: "text", text: "sample dashboard" }], structuredContent };
}

export async function callSample(name: string, args: Args): Promise<Result> {
  await new Promise((r) => setTimeout(r, 350)); // feel a real round trip
  if (name === "show_sales_dashboard") return dashboard(args);
  if (name === "list_orders") {
    const orders = Array.from({ length: 10 }, (_, i) => ({ order_ref: `SO-2026120${i % 9}-AB${i}CD${i}`, order_date: `2026-12-0${(i % 9) + 1}`, customer: (args.customer as string) ?? CUSTOMERS[i % 8][0], city: CUSTOMERS[i % 8][1], lines: 2, units: 6 + i, total: 18000 + i * 7300 }));
    return { content: [{ type: "text", text: "sample orders" }], structuredContent: { orders, nextCursor: args.cursor ? null : "next", matching: { orders: 20, revenue: 642000 } } };
  }
  if (name === "get_report_status") {
    return { content: [{ type: "text", text: "sample report" }], structuredContent: { report_id: args.report_id, from_month: "2026-01", to_month: "2026-12", months: 12, state: "waiting_for_approval", current_step: "Saved. Waiting for an admin to approve it.", steps_done: 15, steps_total: 15, error: null, reason: null, report: { totals: { orders: 141, units: 1290, revenue: 4046700 }, by_month: Array.from({ length: 12 }, (_, i) => ({ month: `2026-${String(i + 1).padStart(2, "0")}`, orders: 8 + (i % 4) * 2, revenue: 240000 + i * 18000 + (i % 3) * 25000 })), top_products: PRODUCTS.slice(0, 5).map((name, i) => ({ name, units: 100 - i * 12, revenue: 900000 - i * 120000 })), top_customers: CUSTOMERS.slice(0, 5).map((c, i) => ({ name: c[0], orders: 20 - i * 3, revenue: 700000 - i * 90000 })), best_month: "2026-11", partial: false } } };
  }
  if (name === "get_sales_summary") {
    const rows = (args.group_by === "month" ? ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"] : args.group_by === "customer" ? CUSTOMERS.map((c) => c[0]) : PRODUCTS).map((group, i) => ({ group, orders: 30 - i * 2, units: 200 - i * 15, revenue: 1_200_000 - i * 110_000 + Math.round(rand() * 90000) }));
    return { content: [{ type: "text", text: "sample summary" }], structuredContent: { group_by: args.group_by ?? "product", rows, groups: rows.length + 2, total: { group: "all", orders: 141, units: 1290, revenue: rows.reduce((s, r) => s + r.revenue, 0) } } };
  }
  return { content: [{ type: "text", text: `The preview has no sample for ${name}.` }], isError: true };
}

export const FIRST_CALL = {
  "sales-dashboard": { tool: "show_sales_dashboard", args: { period: "this_month", panels: ["kpis", "revenue_trend", "target", "top_products", "top_customers", "recent_orders"], title: "Morning overview", compare: true } },
  "orders-table": { tool: "list_orders", args: { limit: 10 } },
  "sales-chart": { tool: "get_sales_summary", args: { group_by: "product" } },
  "task-status": { tool: "get_report_status", args: { report_id: "r2" } },
} as const;
