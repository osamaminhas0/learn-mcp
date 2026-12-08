import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { money, resultText, useStockroomWidget } from "../shared/useStockroomWidget";

// The order form for open_order_form. The tool sends the company's customers and
// products (and anything the model pre-filled from the user's words); the user
// checks and edits the order here, and "Place order" calls create_order through
// the host (app.callServerTool). The server still checks everything again and
// sets the prices: this form only estimates the total.

interface FormData {
  customers: { name: string; email: string; city: string }[];
  products: { name: string; list_price: number }[];
  prefill: { customer_email: string | null; lines: { product: string; quantity: number }[] };
}
interface Line {
  product: string;
  quantity: number;
}
interface CreatedOrder {
  order_ref: string;
  order_date: string;
  customer: string;
  total: number;
}

function OrderForm() {
  const { app, data, error } = useStockroomWidget<FormData>("order-form");
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<Line[]>([{ product: "", quantity: 1 }]);
  const [state, setState] = useState<"editing" | "placing" | "placed">("editing");
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedOrder | null>(null);

  // Start from what the model filled in, if anything.
  useEffect(() => {
    if (!data) return;
    setCustomer(data.prefill.customer_email ?? "");
    setLines(data.prefill.lines.length ? data.prefill.lines : [{ product: "", quantity: 1 }]);
  }, [data]);

  const prices = useMemo(() => new Map(data?.products.map((p) => [p.name, p.list_price]) ?? []), [data]);
  const filled = lines.filter((l) => l.product && l.quantity > 0);
  const estimate = filled.reduce((sum, l) => sum + (prices.get(l.product) ?? 0) * l.quantity, 0);
  const repeated = new Set(filled.map((l) => l.product)).size !== filled.length;
  const ready = customer && filled.length > 0 && !repeated && state === "editing";

  const setLine = (i: number, change: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...change } : l)));

  async function place() {
    if (!app || !ready) return;
    setState("placing");
    setProblem(null);
    try {
      const result = await app.callServerTool({ name: "create_order", arguments: { customer_email: customer, lines: filled } });
      if (result.isError) throw new Error(resultText(result));
      const order = result.structuredContent as unknown as CreatedOrder;
      setCreated(order);
      setState("placed");
      // Tell the model quietly, so a follow-up question ("what did I just order?") has the answer.
      await app.updateModelContext({
        content: [{ type: "text", text: `The user placed order ${order.order_ref} for ${order.customer} from the order form, total ${order.total} PKR.` }],
      });
    } catch (e) {
      setProblem((e as Error).message || "The order could not be placed.");
      setState("editing");
    }
  }

  if (error) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!data) return <div className="widget"><p className="muted">Loading the order form…</p></div>;

  if (state === "placed" && created) {
    return (
      <div className="widget">
        <h1 className="success">Order {created.order_ref} placed</h1>
        <p>
          {created.customer}, {created.order_date}, total {money(created.total)} (at today's list prices).
        </p>
      </div>
    );
  }

  return (
    <div className="widget">
      <h1>New order</h1>
      <p className="sub">Check the details, then place the order. Prices are the current list prices.</p>
      <label>
        Customer
        <select value={customer} onChange={(e) => setCustomer(e.target.value)} disabled={state !== "editing"}>
          <option value="">Choose a customer…</option>
          {data.customers.map((c) => (
            <option key={c.email} value={c.email}>
              {c.name} ({c.city})
            </option>
          ))}
        </select>
      </label>
      {lines.map((line, i) => (
        <div className="row" key={i}>
          <label style={{ flex: 1 }}>
            Product
            <select value={line.product} onChange={(e) => setLine(i, { product: e.target.value })} disabled={state !== "editing"}>
              <option value="">Choose a product…</option>
              {data.products.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} ({money(p.list_price)})
                </option>
              ))}
            </select>
          </label>
          <label>
            Quantity
            <input
              type="number"
              min={1}
              max={1000}
              value={line.quantity}
              onChange={(e) => setLine(i, { quantity: Math.max(1, Math.min(1000, Number(e.target.value) || 1)) })}
              disabled={state !== "editing"}
              style={{ width: 80 }}
            />
          </label>
          {lines.length > 1 && (
            <button aria-label={`Remove line ${i + 1}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} disabled={state !== "editing"}>
              Remove
            </button>
          )}
        </div>
      ))}
      <div className="row">
        <button onClick={() => setLines((ls) => [...ls, { product: "", quantity: 1 }])} disabled={lines.length >= 20 || state !== "editing"}>
          Add a line
        </button>
        <span className="muted">Estimated total: {money(estimate)}</span>
      </div>
      {repeated && <p className="error" role="alert">Each product may appear once: add up the quantity instead.</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="row">
        <button className="primary" onClick={place} disabled={!ready}>
          {state === "placing" ? "Placing…" : "Place order"}
        </button>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
