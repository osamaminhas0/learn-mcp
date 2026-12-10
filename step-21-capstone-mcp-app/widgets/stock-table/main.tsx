import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { count, DataTable, Empty, type Column } from "../shared/ui";
import { useStockroomWidget } from "../shared/useStockroomWidget";

// The stock table for show_stock: every product with its stock, low ones
// flagged. "Reorder the low items" asks the model, as the user, to open the
// reorder form, so the next step happens in the chat where the user can see it.

interface StockRow {
  sku: string;
  name: string;
  unit: string;
  on_hand: number;
  reorder_point: number;
  reorder_qty: number;
  unit_cost: number;
  low: boolean;
}
interface StockData {
  products: StockRow[];
  total: number;
}

const columns: Column<StockRow>[] = [
  { key: "sku", label: "SKU", value: (r) => r.sku },
  { key: "name", label: "Product", value: (r) => r.name },
  { key: "on_hand", label: "On hand", numeric: true, value: (r) => r.on_hand, render: (r) => `${count(r.on_hand)} ${r.unit}` },
  { key: "reorder_point", label: "Reorder at", numeric: true, value: (r) => r.reorder_point },
  {
    key: "status",
    label: "Status",
    value: (r) => (r.low ? 0 : 1),
    render: (r) => <span className={`pill ${r.low ? "bad" : "good"}`}>{r.low ? "Low" : "OK"}</span>,
  },
];

function StockTable() {
  const { app, data, error } = useStockroomWidget<StockData>("stock-table");
  const [asked, setAsked] = useState(false);

  if (error) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!data) return <div className="widget"><p className="muted">Loading the stock…</p></div>;
  if (data.products.length === 0) return <div className="widget"><Empty glyph="📦" title="No products match." /></div>;

  const low = data.products.filter((p) => p.low);
  async function reorder() {
    if (!app || low.length === 0) return;
    setAsked(true);
    await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: `Open the reorder form for ${low.map((p) => p.sku).join(", ")}.` }],
    });
  }

  return (
    <div className="widget">
      <div className="row">
        <h1>Stock on hand</h1>
        <span className="spacer" />
        {low.length > 0 && <span className="pill bad">{low.length} low</span>}
      </div>
      <p className="sub">
        {data.total > data.products.length ? `Showing ${data.products.length} of ${data.total} products.` : `${data.total} product(s).`} Click a column to sort.
      </p>
      <DataTable columns={columns} rows={data.products} rowKey={(r) => r.sku} />
      {low.length > 0 && (
        <div className="row" style={{ marginTop: 12 }}>
          <button className="primary" onClick={reorder} disabled={asked || !app}>
            {asked ? "Asked for the reorder form" : `Reorder the ${low.length} low item(s)`}
          </button>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StockTable />
  </StrictMode>,
);
