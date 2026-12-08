import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { money, useStockroomWidget } from "../shared/useStockroomWidget";

// The sales chart for get_sales_summary: horizontal bars drawn in plain SVG (no
// chart library, so the widget stays small), plus the same numbers as a table
// for screen readers and for anyone who wants exact figures.

interface Group {
  group: string;
  orders: number;
  units: number;
  revenue: number;
}
interface Summary {
  group_by: "month" | "product" | "customer";
  rows: Group[];
  groups: number;
  total: Group;
}

const BAR = 22;
const GAP = 8;
const LABEL = 150;
const WIDTH = 560;

function SalesChart() {
  const { data, error } = useStockroomWidget<Summary>("sales-chart");

  if (error) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!data) return <div className="widget"><p className="muted">Loading sales…</p></div>;
  if (data.rows.length === 0) return <div className="widget"><p className="muted">No sales in this period.</p></div>;

  const max = Math.max(...data.rows.map((r) => r.revenue), 1);
  const height = data.rows.length * (BAR + GAP);
  const barSpace = WIDTH - LABEL - 110;

  return (
    <div className="widget">
      <h1>Sales by {data.group_by}</h1>
      <p className="sub">
        {data.total.orders} orders, {data.total.units} units, {money(data.total.revenue)} in all
        {data.groups > data.rows.length ? `. Top ${data.rows.length} of ${data.groups}.` : "."}
      </p>
      <svg viewBox={`0 0 ${WIDTH} ${height}`} width="100%" role="img" aria-label={`Revenue by ${data.group_by}`}>
        {data.rows.map((r, i) => {
          const y = i * (BAR + GAP);
          const w = Math.max(2, (r.revenue / max) * barSpace);
          return (
            <g key={r.group}>
              <text x={LABEL - 8} y={y + BAR * 0.7} textAnchor="end" fontSize="12" fill="currentColor">
                {r.group.length > 22 ? r.group.slice(0, 21) + "…" : r.group}
              </text>
              <rect x={LABEL} y={y} width={w} height={BAR} rx="3" fill="var(--color-text-info, #2563eb)">
                <title>{`${r.group}: ${money(r.revenue)}, ${r.orders} orders`}</title>
              </rect>
              <text x={LABEL + w + 6} y={y + BAR * 0.7} fontSize="12" fill="currentColor">
                {money(r.revenue)}
              </text>
            </g>
          );
        })}
      </svg>
      <details>
        <summary className="sub">Show the numbers</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">{data.group_by}</th>
              <th scope="col" className="num">Orders</th>
              <th scope="col" className="num">Units</th>
              <th scope="col" className="num">Revenue</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.group}>
                <td>{r.group}</td>
                <td className="num">{r.orders}</td>
                <td className="num">{r.units}</td>
                <td className="num">{money(r.revenue)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td className="num">{data.total.orders}</td>
              <td className="num">{data.total.units}</td>
              <td className="num">{money(data.total.revenue)}</td>
            </tr>
          </tfoot>
        </table>
      </details>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
