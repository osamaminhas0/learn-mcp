import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { resultText, useStockroomWidget } from "../shared/useStockroomWidget";
import { BarList, compactMoney, count, DataTable, Empty, Mini, money, Segmented, Skeleton, SvgDefs, TrendChart, type Column } from "../shared/ui";

// The sales chart for get_sales_summary. Months draw as a trend (an area over
// time); products and customers as ranked bars with each one's share. The
// switch above the chart calls get_sales_summary again through the host with a
// different group_by, so the person can change the view without asking the
// model. All drawing is plain SVG and CSS: no chart library, so the widget
// stays small and nothing loads from outside the sandbox.

type GroupBy = "month" | "product" | "customer";
interface Group {
  group: string;
  orders: number;
  units: number;
  revenue: number;
}
interface Summary {
  group_by: GroupBy;
  rows: Group[];
  groups: number;
  total: Group;
}

const VIEWS: { value: GroupBy; label: string }[] = [
  { value: "month", label: "By month" },
  { value: "product", label: "By product" },
  { value: "customer", label: "By customer" },
];

function SalesChart() {
  const { app, data, input, error } = useStockroomWidget<Summary>("sales-chart");
  const [shown, setShown] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

  useEffect(() => {
    if (data) setShown(data);
  }, [data]);

  async function switchTo(group_by: GroupBy) {
    if (!app || !shown || group_by === shown.group_by) return;
    setBusy(true);
    setSwitchError(null);
    try {
      const result = await app.callServerTool({ name: "get_sales_summary", arguments: { ...input, group_by } });
      if (result.isError) throw new Error(resultText(result));
      setShown(result.structuredContent as unknown as Summary);
    } catch (e) {
      setSwitchError((e as Error).message || "Couldn't change the view.");
    } finally {
      setBusy(false);
    }
  }

  if (error) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!shown) {
    return (
      <div className="widget">
        <Skeleton height={110} />
        <div style={{ height: 12 }} />
        <Skeleton height={240} />
      </div>
    );
  }

  const total = shown.total.revenue || 1;
  const months = [...shown.rows].sort((a, b) => a.group.localeCompare(b.group));
  const columns: Column<Group>[] = [
    { key: "group", label: shown.group_by[0]!.toUpperCase() + shown.group_by.slice(1), value: (r) => r.group },
    { key: "orders", label: "Orders", numeric: true, value: (r) => r.orders, render: (r) => count(r.orders) },
    { key: "units", label: "Units", numeric: true, value: (r) => r.units, render: (r) => count(r.units) },
    { key: "revenue", label: "Revenue", numeric: true, value: (r) => r.revenue, render: (r) => money(r.revenue) },
  ];

  return (
    <div className="widget">
      <SvgDefs />
      <header className="hero compact">
        <div className="eyebrow"><span aria-hidden="true">◆</span> Stockroom · sales {busy && <span className="spinner" aria-label="Updating" />}</div>
        <h1>Sales by {shown.group_by}</h1>
        <p className="sub">{shown.groups > shown.rows.length ? `Top ${shown.rows.length} of ${shown.groups}` : `All ${shown.groups}`} {shown.group_by === "month" ? "months" : shown.group_by === "product" ? "products" : "customers"}</p>
        <div className="minis">
          <Mini label="Revenue" value={shown.total.revenue} format={compactMoney} />
          <Mini label="Orders" value={shown.total.orders} format={count} />
          <Mini label="Units" value={shown.total.units} format={count} />
        </div>
        {app && (
          <div className="controls">
            <Segmented label="Group by" options={VIEWS} value={shown.group_by} disabled={busy} onChange={(v) => void switchTo(v)} />
          </div>
        )}
      </header>
      {switchError && <p className="error" role="alert">{switchError}</p>}

      <section className="card" style={{ opacity: busy ? 0.6 : 1, transition: "opacity 0.2s" }}>
        {shown.rows.length === 0 ? (
          <Empty glyph="📭" title="No sales in this period">Try a wider date range.</Empty>
        ) : shown.group_by === "month" ? (
          <TrendChart
            points={months.map((r) => ({ label: r.group, current: r.revenue, previous: null }))}
            currentLabel="Revenue"
            format={compactMoney}
          />
        ) : (
          <BarList rows={shown.rows.map((r) => ({ name: r.group, value: r.revenue, share: r.revenue / total, detail: `${count(r.orders)} orders` }))} format={compactMoney} />
        )}
        <details style={{ marginTop: 10 }}>
          <summary className="sub">Show the numbers</summary>
          <DataTable columns={columns} rows={shown.group_by === "month" ? months : shown.rows} rowKey={(r) => r.group} maxHeight={300} />
          <p className="tiny" style={{ marginTop: 6 }}>Total: {count(shown.total.orders)} orders, {count(shown.total.units)} units, {money(shown.total.revenue)}.</p>
        </details>
      </section>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
