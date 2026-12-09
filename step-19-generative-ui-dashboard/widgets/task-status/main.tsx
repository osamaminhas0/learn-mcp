import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { money, resultText, useStockroomWidget } from "../shared/useStockroomWidget";

// The TaskStatus widget (step 14), for generate_sales_report and
// get_report_status. It shows the report's progress while it runs, the size
// question while it waits for the user (with Run and Cancel buttons), and then
// the finished report.
//
// The data always comes from tool results: the first one the host hands over,
// then get_report_status, which the widget calls through the host every few
// seconds while the report is still moving (app.callServerTool runs as the
// user, so it stays inside the user's company). In a host that runs the tool as
// an MCP task, the host hands over the task's final result instead, which has
// the same shape.

interface Status {
  report_id: string;
  from_month: string;
  to_month: string;
  months: number;
  state: string;
  current_step: string;
  steps_done: number;
  steps_total: number;
  error: string | null;
  reason: string | null;
  report: {
    totals: { orders: number; units: number; revenue: number };
    by_month: { month: string; orders: number; revenue: number }[];
    top_products: { name: string; units: number; revenue: number }[];
    top_customers: { name: string; orders: number; revenue: number }[];
    best_month: string | null;
    partial: boolean;
  } | null;
}

/** States that change on their own, so the widget keeps checking. */
const MOVING = new Set(["running", "publishing"]);
const POLL_MS = 3000;

function TaskStatus() {
  const { app, data, error } = useStockroomWidget<Status>("task-status");
  const [status, setStatus] = useState<Status | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A fresh tool result replaces whatever we had.
  useEffect(() => {
    if (data?.report_id) setStatus(data);
  }, [data]);

  // Poll while the report is still moving on its own.
  useEffect(() => {
    if (!app || !status || !MOVING.has(status.state)) return;
    const timer = setTimeout(async () => {
      try {
        const result = await app.callServerTool({ name: "get_report_status", arguments: { report_id: status.report_id } });
        if (result.isError) throw new Error(resultText(result));
        setStatus(result.structuredContent as unknown as Status);
      } catch (e) {
        setActionError((e as Error).message || "Couldn't check the report.");
      }
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [app, status]);

  async function act(name: "confirm_report_size" | "cancel_sales_report", args: Record<string, unknown>) {
    if (!app || !status) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await app.callServerTool({ name, arguments: { report_id: status.report_id, ...args } });
      if (result.isError) throw new Error(resultText(result));
      setStatus(result.structuredContent as unknown as Status);
    } catch (e) {
      setActionError((e as Error).message || "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  if (error) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!status) return <div className="widget"><p className="muted">Starting the report…</p></div>;

  const monthsRead = Math.min(status.steps_done, status.months);
  const percent = status.report ? 100 : Math.round((monthsRead / status.months) * 100);
  const r = status.report;

  return (
    <div className="widget">
      <h1>Sales report {status.from_month} to {status.to_month}</h1>
      <p className="sub">
        {status.months} months · <strong>{status.state.replaceAll("_", " ")}</strong>
      </p>

      <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Months read"
        style={{ height: 8, borderRadius: 4, background: "var(--color-background-secondary, #8882)", overflow: "hidden", margin: "6px 0" }}>
        <div style={{ width: `${percent}%`, height: "100%", background: "var(--color-text-info, #2563eb)", transition: "width 0.4s" }} />
      </div>
      <p className="sub" aria-live="polite">{status.current_step}{status.reason ? ` ${status.reason}` : ""}</p>
      {status.error && <p className="error" role="alert">{status.error}</p>}

      {status.state === "waiting_for_confirmation" && (
        <div className="row">
          <button className="primary" disabled={busy} onClick={() => act("confirm_report_size", { confirm: true })}>Run the {status.months}-month report</button>
          <button disabled={busy} onClick={() => act("confirm_report_size", { confirm: false })}>Don't run it</button>
        </div>
      )}
      {status.state === "running" && (
        <div className="row">
          <button disabled={busy} onClick={() => act("cancel_sales_report", {})}>Cancel</button>
        </div>
      )}
      {actionError && <p className="error" role="alert">{actionError}</p>}

      {r && (
        <>
          <p>
            <strong>{money(r.totals.revenue)}</strong> from {r.totals.orders} orders ({r.totals.units} units). Best month: {r.best_month ?? "none"}.
          </p>
          <table>
            <caption className="sub">Top products</caption>
            <thead><tr><th scope="col">Product</th><th scope="col" className="num">Units</th><th scope="col" className="num">Revenue</th></tr></thead>
            <tbody>
              {r.top_products.slice(0, 5).map((p) => (
                <tr key={p.name}><td>{p.name}</td><td className="num">{p.units}</td><td className="num">{money(p.revenue)}</td></tr>
              ))}
            </tbody>
          </table>
          <table>
            <caption className="sub">Top customers</caption>
            <thead><tr><th scope="col">Customer</th><th scope="col" className="num">Orders</th><th scope="col" className="num">Revenue</th></tr></thead>
            <tbody>
              {r.top_customers.slice(0, 5).map((c) => (
                <tr key={c.name}><td>{c.name}</td><td className="num">{c.orders}</td><td className="num">{money(c.revenue)}</td></tr>
              ))}
            </tbody>
          </table>
          {r.partial && <p className="sub">Some months had over 500 products or customers, so these lists may be incomplete.</p>}
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
