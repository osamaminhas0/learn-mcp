import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { money, resultText, useStockroomWidget } from "../shared/useStockroomWidget";

// The orders table for list_orders. It shows the page the model asked for, and
// "Load more" fetches the next page by calling list_orders again through the
// host (app.callServerTool), with the same filters and the tool's own cursor.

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

  // A new result from the model replaces the table.
  useEffect(() => {
    if (data) {
      setOrders(data.orders);
      setCursor(data.nextCursor);
    }
  }, [data]);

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

  if (error) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!data) return <div className="widget"><p className="muted">Loading orders…</p></div>;

  return (
    <div className="widget">
      <h1>Orders</h1>
      <p className="sub">
        {data.matching.orders} matching orders, {money(data.matching.revenue)} in all. Showing {orders.length}.
      </p>
      {orders.length === 0 ? (
        <p className="muted">No orders match these filters.</p>
      ) : (
        <div className="scroll">
          <table>
            <caption className="sub">Newest first</caption>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Date</th>
                <th scope="col">Customer</th>
                <th scope="col">City</th>
                <th scope="col" className="num">Units</th>
                <th scope="col" className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.order_ref}>
                  <td>{o.order_ref}</td>
                  <td>{o.order_date}</td>
                  <td>{o.customer}</td>
                  <td>{o.city}</td>
                  <td className="num">{o.units}</td>
                  <td className="num">{money(o.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="row">
        {cursor && (
          <button onClick={loadMore} disabled={loading}>
            {loading ? "Loading…" : "Load more"}
          </button>
        )}
        {moreError && <span className="error" role="alert">{moreError}</span>}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
