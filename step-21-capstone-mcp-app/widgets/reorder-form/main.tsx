import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { Empty } from "../shared/ui";
import { money, resultText, useStockroomWidget } from "../shared/useStockroomWidget";

// The reorder form for open_reorder_form. The tool sends the low products, what
// is already on order, a suggested quantity and each supplier's price. The user
// picks quantities and suppliers here; "Create purchase orders" calls
// create_purchase_order once per supplier, through the host. The server checks
// everything again and sets the prices, and each PO still waits for a manager.

interface Offer {
  supplier: string;
  email: string;
  unit_price: number;
  lead_time_days: number;
}
interface Product {
  sku: string;
  name: string;
  unit: string;
  on_hand: number;
  on_order: number;
  reorder_point: number;
  suggested_qty: number;
  offers: Offer[];
}
interface FormData {
  products: Product[];
}
interface Choice {
  quantity: number;
  supplier: string; // email, "" when the product has no supplier
}
interface Created {
  supplier: string;
  ref: string;
  total: number;
  already: boolean;
}

function ReorderForm() {
  const { app, data, error } = useStockroomWidget<FormData>("reorder-form");
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [state, setState] = useState<"editing" | "creating" | "done">("editing");
  const [created, setCreated] = useState<Created[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  // Start from the suggestions: the suggested quantity from the cheapest supplier.
  useEffect(() => {
    if (!data) return;
    setChoices(Object.fromEntries(data.products.map((p) => [p.sku, { quantity: p.suggested_qty, supplier: p.offers[0]?.email ?? "" }])));
  }, [data]);

  // The order lines grouped by supplier: one PO each.
  const bySupplier = useMemo(() => {
    const groups = new Map<string, { name: string; lines: { sku: string; quantity: number; price: number }[] }>();
    for (const p of data?.products ?? []) {
      const c = choices[p.sku];
      if (!c || c.quantity <= 0 || !c.supplier) continue;
      const offer = p.offers.find((o) => o.email === c.supplier);
      if (!offer) continue;
      const group = groups.get(c.supplier) ?? { name: offer.supplier, lines: [] };
      group.lines.push({ sku: p.sku, quantity: c.quantity, price: offer.unit_price });
      groups.set(c.supplier, group);
    }
    return groups;
  }, [data, choices]);
  const estimate = [...bySupplier.values()].reduce((sum, g) => sum + g.lines.reduce((s, l) => s + l.quantity * l.price, 0), 0);

  const set = (sku: string, change: Partial<Choice>) => setChoices((cs) => ({ ...cs, [sku]: { ...cs[sku], ...change } }));

  async function create() {
    if (!app || bySupplier.size === 0) return;
    setState("creating");
    setProblem(null);
    const made: Created[] = [];
    try {
      for (const [email, group] of bySupplier) {
        const result = await app.callServerTool({
          name: "create_purchase_order",
          arguments: { supplier: email, lines: group.lines.map((l) => ({ sku: l.sku, quantity: l.quantity })), note: "From the reorder form" },
        });
        if (result.isError) throw new Error(`${group.name}: ${resultText(result)}`);
        const out = result.structuredContent as unknown as { po: { ref: string; total: number }; already_created: boolean };
        made.push({ supplier: group.name, ref: out.po.ref, total: out.po.total, already: out.already_created });
      }
      setCreated(made);
      setState("done");
      await app.updateModelContext({
        content: [{ type: "text", text: `From the reorder form the user created purchase orders ${made.map((m) => m.ref).join(", ")}; each waits for a manager's approval.` }],
      });
    } catch (e) {
      // Keep what was made before the failure on screen; a retry returns those same POs.
      setCreated(made);
      setProblem((e as Error).message || "The purchase orders could not be created.");
      setState("editing");
    }
  }

  if (error) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!data) return <div className="widget"><p className="muted">Loading the reorder form…</p></div>;
  if (data.products.length === 0) return <div className="widget"><Empty glyph="✅" title="Nothing is below its reorder point." /></div>;

  if (state === "done") {
    return (
      <div className="widget">
        <h1 className="success">Purchase orders created</h1>
        <ul>
          {created.map((c) => (
            <li key={c.ref}>
              <b>{c.ref}</b> to {c.supplier}, {money(c.total)}{c.already ? " (already created earlier today)" : ""}
            </li>
          ))}
        </ul>
        <p className="sub">Each one waits for a manager's approval before it goes to the supplier.</p>
      </div>
    );
  }

  return (
    <div className="widget">
      <h1>Reorder</h1>
      <p className="sub">Suggested quantities skip what is already on order. Set a quantity to 0 to leave a product out.</p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="num">On hand</th>
              <th scope="col" className="num">On order</th>
              <th scope="col">Supplier</th>
              <th scope="col" className="num">Quantity</th>
            </tr>
          </thead>
          <tbody>
            {data.products.map((p) => {
              const c = choices[p.sku] ?? { quantity: 0, supplier: "" };
              return (
                <tr key={p.sku}>
                  <td>
                    <b>{p.sku}</b> {p.name}
                  </td>
                  <td className="num">{p.on_hand} / {p.reorder_point}</td>
                  <td className="num">{p.on_order}</td>
                  <td>
                    {p.offers.length === 0 ? (
                      <span className="pill warn">No supplier sells it</span>
                    ) : (
                      <select aria-label={`Supplier for ${p.sku}`} value={c.supplier} onChange={(e) => set(p.sku, { supplier: e.target.value })} disabled={state !== "editing"}>
                        {p.offers.map((o) => (
                          <option key={o.email} value={o.email}>
                            {o.supplier}: {money(o.unit_price)}, {o.lead_time_days} day(s)
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      aria-label={`Quantity of ${p.sku}`}
                      min={0}
                      max={100000}
                      value={c.quantity}
                      onChange={(e) => set(p.sku, { quantity: Math.max(0, Math.min(100000, Math.floor(Number(e.target.value) || 0))) })}
                      disabled={state !== "editing" || p.offers.length === 0}
                      style={{ width: 90 }}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {created.length > 0 && <p className="success">Already created: {created.map((c) => c.ref).join(", ")}</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      <div className="row" style={{ marginTop: 12 }}>
        <button className="primary" onClick={create} disabled={state !== "editing" || bySupplier.size === 0 || !app}>
          {state === "creating" ? "Creating…" : `Create ${bySupplier.size} purchase order(s)`}
        </button>
        <span className="muted">Estimated total: {money(estimate)}</span>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ReorderForm />
  </StrictMode>,
);
