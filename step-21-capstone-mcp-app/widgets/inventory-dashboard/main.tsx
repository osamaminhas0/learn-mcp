import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { BarList, Card, count, DashboardSkeleton, DataTable, Empty, KpiCard, type Column } from "../shared/ui";
import { money, useStockroomWidget } from "../shared/useStockroomWidget";

// The manager's KPI dashboard for show_inventory_dashboard: stock value, what is
// low, what waits for approval and what is late. Clicking an order asks the
// model, as the user, to show it (the PO card), so every action stays in the chat.

interface PoRow {
  ref: string;
  supplier: string;
  status: string;
  total: number;
  expected_by: string | null;
  days_late: number;
}
interface Dashboard {
  kpis: { stock_value: number; products: number; low_stock: number; open_orders: number; open_order_value: number; pending_approval: number; late_deliveries: number };
  low_stock: { sku: string; name: string; on_hand: number; reorder_point: number; on_order: number }[];
  waiting_approval: PoRow[];
  late: PoRow[];
}

function Dashboard() {
  const { app, data, error } = useStockroomWidget<Dashboard>("inventory-dashboard");
  if (error) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!data) return <DashboardSkeleton />;

  const open = (ref: string) => app?.sendMessage({ role: "user", content: [{ type: "text", text: `Show purchase order ${ref}.` }] });
  const poColumns = (late: boolean): Column<PoRow>[] => [
    { key: "ref", label: "Order", value: (r) => r.ref, render: (r) => <button className="ghost" onClick={() => open(r.ref)} disabled={!app}>{r.ref}</button> },
    { key: "supplier", label: "Supplier", value: (r) => r.supplier },
    { key: "total", label: "Total", numeric: true, value: (r) => r.total, render: (r) => money(r.total) },
    late
      ? { key: "days_late", label: "Days late", numeric: true, value: (r) => r.days_late }
      : { key: "status", label: "Status", value: (r) => r.status.replace("_", " ") },
  ];
  const k = data.kpis;

  return (
    <div className="widget">
      <h1>Inventory overview</h1>
      <p className="sub">{k.products} products, {k.open_orders} open purchase order(s) worth {money(k.open_order_value)}.</p>
      <div className="grid" style={{ marginTop: 12 }}>
        <KpiCard label="Stock value" value={k.stock_value} format={money} color="var(--palette-1)" />
        <KpiCard label="Below reorder point" value={k.low_stock} format={count} color="var(--palette-2)" hint={`of ${k.products} products`} delay={60} />
        <KpiCard label="Waiting for approval" value={k.pending_approval} format={count} color="var(--palette-3)" delay={120} />
        <KpiCard label="Late deliveries" value={k.late_deliveries} format={count} color="var(--palette-4)" delay={180} />

        <Card title="Lowest stock" icon="📦" span={6} delay={240}>
          {data.low_stock.length === 0 ? (
            <Empty glyph="✅" title="Nothing is below its reorder point." />
          ) : (
            <BarList
              rows={data.low_stock.map((p) => ({
                name: `${p.sku} ${p.name}`,
                value: p.on_hand,
                share: p.reorder_point > 0 ? Math.min(1, p.on_hand / p.reorder_point) : 1,
                detail: `reorder at ${p.reorder_point}${p.on_order ? `, ${p.on_order} on order` : ""}`,
              }))}
              format={count}
            />
          )}
        </Card>
        <Card title="Late deliveries" icon="⏰" span={6} delay={300}>
          {data.late.length === 0 ? <Empty glyph="🚚" title="Nothing is late." /> : <DataTable columns={poColumns(true)} rows={data.late} rowKey={(r) => r.ref} maxHeight={240} />}
        </Card>
        <Card title="Waiting for approval" icon="📝" span={12} delay={360}>
          {data.waiting_approval.length === 0 ? (
            <Empty glyph="👍" title="No order is waiting." />
          ) : (
            <DataTable columns={poColumns(false)} rows={data.waiting_approval} rowKey={(r) => r.ref} maxHeight={240} />
          )}
        </Card>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Dashboard />
  </StrictMode>,
);
