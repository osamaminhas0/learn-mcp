import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { resultText, useStockroomWidget } from "../shared/useStockroomWidget";
import { compactMoney, count, DataTable, Empty, Mini, money, Skeleton, toCsv, type Column } from "../shared/ui";

// The orders table for list_orders. It shows the page the model asked for, and
// "Load more" fetches the next page by calling list_orders again through the
// host (app.callServerTool), with the same filters and the tool's own cursor.
// Columns sort in the widget, over the rows already shown; the server's order
// (newest first) is the default.

interface Order {
  order_ref: string;
  order_date: string;
  customer: string;
  city: string;
  lines: number;
  units: number;
  total: number;
}
interface OrdersPage {
  orders: Order[];
  nextCursor: string | null;
  matching: { orders: number; revenue: number };
}

function OrdersTable() {
  const { app, data, input, error } = useStockroomWidget<OrdersPage>("orders-table");
  const [orders, setOrders] = useState<Order[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const caps = app?.getHostCapabilities();

  // A new result from the model replaces the table.
  useEffect(() => {
    if (data) {
      setOrders(data.orders);
      setCursor(data.nextCursor);
    }
  }, [data]);

  const flash = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(null), 2600);
  };

  async function loadMore() {
    if (!app || !cursor) return;
    setLoading(true);
    setMoreError(null);
    try {
      const result = await app.callServerTool({ name: "list_orders", arguments: { ...input, cursor } });
      if (result.isError) throw new Error(resultText(result));
      const page = result.structuredContent as unknown as OrdersPage;
      setOrders((shown) => [...shown, ...page.orders]);
      setCursor(page.nextCursor);
    } catch (e) {
      setMoreError((e as Error).message || "Couldn't load more orders.");
    } finally {
      setLoading(false);
    }
  }

  async function exportCsv() {
    if (!app) return;
    const csv = toCsv([["order", "date", "customer", "city", "lines", "units", "total_pkr"], ...orders.map((o) => [o.order_ref, o.order_date, o.customer, o.city, o.lines, o.units, o.total])]);
    try {
      const r = await app.downloadFile({ contents: [{ type: "resource", resource: { uri: "file:///stockroom-orders.csv", mimeType: "text/csv", text: csv } }] });
      if (r.isError) flash("The download was cancelled.");
    } catch {
      flash("This chat app can't download files.");
    }
  }

  if (error) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!data) {
    return (
      <div className="widget">
        <Skeleton height={92} />
        <div style={{ height: 12 }} />
        <Skeleton height={260} />
      </div>
    );
  }

  // A large order is one at least twice the average of the rows shown: worth a second look.
  const avg = orders.length ? orders.reduce((s, o) => s + o.total, 0) / orders.length : 0;
  const columns: Column<Order>[] = [
    { key: "ref", label: "Order", value: (o) => o.order_ref, render: (o) => <span className="ref">{o.order_ref}</span> },
    { key: "date", label: "Date", value: (o) => o.order_date },
    { key: "customer", label: "Customer", value: (o) => o.customer },
    { key: "city", label: "City", value: (o) => o.city },
    { key: "units", label: "Units", numeric: true, value: (o) => o.units },
    {
      key: "total",
      label: "Total",
      numeric: true,
      value: (o) => o.total,
      render: (o) => (
        <>
          {o.total >= avg * 2 && orders.length > 3 && <span className="pill warn" style={{ marginRight: 6 }}>large</span>}
          {money(o.total)}
        </>
      ),
    },
  ];

  return (
    <div className="widget">
      <header className="hero compact">
        <div className="head-row">
          <div>
            <div className="eyebrow"><span aria-hidden="true">◆</span> Stockroom · orders</div>
            <h1>Orders</h1>
            <p className="sub">Newest first · showing {count(orders.length)} of {count(data.matching.orders)}</p>
          </div>
          <span className="spacer" />
          {caps?.downloadFile && orders.length > 0 && (
            <button type="button" className="icon" title="Download CSV" aria-label="Download CSV" onClick={() => void exportCsv()}>⇩</button>
          )}
        </div>
        <div className="minis">
          <Mini label="Matching orders" value={data.matching.orders} format={count} />
          <Mini label="Revenue" value={data.matching.revenue} format={compactMoney} />
          <Mini label="Average order" value={data.matching.orders ? data.matching.revenue / data.matching.orders : 0} format={compactMoney} />
        </div>
      </header>

      <section className="card">
        {orders.length === 0 ? (
          <Empty glyph="🧾" title="No orders match these filters">Try a wider date range or another customer.</Empty>
        ) : (
          <DataTable columns={columns} rows={orders} rowKey={(o) => o.order_ref} caption="Click a column to sort the rows shown" maxHeight={420} />
        )}
        <div className="table-foot">
          {cursor && (
            <button type="button" className="primary" onClick={() => void loadMore()} disabled={loading}>
              {loading ? "Loading…" : "Load more"}
            </button>
          )}
          {moreError && <span className="error" role="alert">{moreError}</span>}
          <span className="spacer" />
          <span className="pill info">🔒 Your company only</span>
        </div>
      </section>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
