import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { money, resultText, useStockroomWidget } from "../shared/useStockroomWidget";
import { stepStates, type Status } from "./steps";

// One purchase order, for every PO tool (create, get, approve, cancel, confirm
// delivery). The buttons offer the next step for the order's status and call
// the tool through the host; the server decides who may do it (a staff member
// pressing Approve gets the server's own 403 message here). Cancelling asks
// first: the server's first answer is a confirmation, shown here, and only the
// user's own click sends the second call with its token.

interface Po {
  ref: string;
  status: Status;
  supplier: { name: string; email: string; lead_time_days: number };
  note: string | null;
  created_at: string;
  lines: { sku: string; name: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
  expected_by: string | null;
  late: boolean;
  history: { status: Status; at: string; by_service: boolean }[];
}
/** The PO tools answer with the PO itself (get), or { po, ... } (the others), or a confirmation request. */
type Reply = Partial<Po> & { po?: Po; changed?: boolean; already_created?: boolean; confirmation_required?: boolean; summary?: string; confirmation_token?: string };

const LABEL: Record<Status, string> = { pending_approval: "Waiting for approval", approved: "Approved", sent: "Sent", received: "Received", cancelled: "Cancelled" };
const PILL: Record<Status, string> = { pending_approval: "warn", approved: "info", sent: "info", received: "good", cancelled: "neutral" };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

const poOf = (reply: Reply | null): Po | null => (reply?.po ?? (reply?.ref ? (reply as Po) : null));

function PoCard() {
  const { app, data, error } = useStockroomWidget<Reply>("po-card");
  const [po, setPo] = useState<Po | null>(null);
  const [pending, setPending] = useState<{ summary: string; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);

  useEffect(() => {
    if (!data) return;
    const found = poOf(data);
    if (found) setPo(found);
    if (data.confirmation_required && data.summary && data.confirmation_token) setPending({ summary: data.summary, token: data.confirmation_token });
  }, [data]);

  async function run(name: string, args: Record<string, unknown>, done: string) {
    if (!app || !po) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await app.callServerTool({ name, arguments: { ref: po.ref, ...args } });
      if (result.isError) throw new Error(resultText(result));
      const reply = result.structuredContent as unknown as Reply;
      if (reply.confirmation_required && reply.summary && reply.confirmation_token) {
        setPending({ summary: reply.summary, token: reply.confirmation_token });
        return;
      }
      const next = poOf(reply);
      if (next) setPo(next);
      setPending(null);
      setMessage({ kind: "success", text: done });
      await app.updateModelContext({ content: [{ type: "text", text: `From the purchase order card: ${po.ref} is now ${next?.status ?? "changed"}.` }] });
    } catch (e) {
      setMessage({ kind: "error", text: (e as Error).message || "That didn't work." });
    } finally {
      setBusy(false);
    }
  }

  if (error && !po) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!po && pending) {
    return (
      <div className="widget">
        <p>{pending.summary}</p>
        <p className="muted">Answer in the chat to go ahead.</p>
      </div>
    );
  }
  if (!po) return <div className="widget"><p className="muted">Loading the purchase order…</p></div>;

  return (
    <div className="widget">
      <div className="row">
        <h1>{po.ref}</h1>
        <span className="spacer" />
        <span className={`pill ${PILL[po.status]}`}>{LABEL[po.status]}</span>
        {po.late && <span className="pill bad">Late</span>}
      </div>
      <p className="sub">
        To {po.supplier.name} ({po.supplier.email}), created {day(po.created_at)}
        {po.expected_by ? `, due ${day(po.expected_by)}` : ""}.
      </p>

      <ol className="row" aria-label="Progress" style={{ listStyle: "none", padding: 0, gap: 8 }}>
        {/* Green only for what the history really has: a skipped step stays grey. */}
        {stepStates(po.status, po.history).map(({ step, done, current }) => (
          <li key={step} className={`pill ${done ? "good" : "neutral"}`} aria-current={current ? "step" : undefined}>
            {LABEL[step]}
          </li>
        ))}
      </ol>

      <table>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col" className="num">Qty</th>
            <th scope="col" className="num">Price</th>
            <th scope="col" className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {po.lines.map((l) => (
            <tr key={l.sku}>
              <td><b>{l.sku}</b> {l.name}</td>
              <td className="num">{l.quantity}</td>
              <td className="num">{money(l.unit_price)}</td>
              <td className="num">{money(l.line_total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={3}>Total</td>
            <td className="num">{money(po.total)}</td>
          </tr>
        </tfoot>
      </table>
      {po.note && <p className="muted">Note: {po.note}</p>}

      {pending ? (
        <div className="card" role="alertdialog" aria-label="Confirm" style={{ marginTop: 12 }}>
          <p>{pending.summary}</p>
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => run("cancel_purchase_order", { confirmation_token: pending.token }, "Cancelled.")}>Yes, cancel it</button>
            <button className="ghost" disabled={busy} onClick={() => setPending(null)}>Keep it</button>
          </div>
        </div>
      ) : (
        <div className="row" style={{ marginTop: 12 }}>
          {po.status === "pending_approval" && <button className="primary" disabled={busy || !app} onClick={() => run("approve_purchase_order", {}, "Approved.")}>Approve</button>}
          {po.status === "approved" && <span className="muted">Goes to the supplier about a minute after approval; the delivery can be confirmed once it is sent.</span>}
          {po.status === "sent" && (
            <button className="primary" disabled={busy || !app} onClick={() => run("confirm_delivery", {}, "Delivery recorded; the stock went up.")}>Confirm delivery</button>
          )}
          {po.status !== "received" && po.status !== "cancelled" && <button disabled={busy || !app} onClick={() => run("cancel_purchase_order", {}, "Cancelled.")}>Cancel order</button>}
        </div>
      )}
      {message && <p className={message.kind} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p>}

      <details style={{ marginTop: 12 }}>
        <summary>History</summary>
        <ul>
          {po.history.map((h) => (
            <li key={h.status}>{LABEL[h.status]}: {day(h.at)}{h.by_service ? " (by Stockroom)" : ""}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PoCard />
  </StrictMode>,
);
