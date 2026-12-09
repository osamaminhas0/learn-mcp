import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { resultText, useStockroomWidget } from "../shared/useStockroomWidget";
import { BarList, Card, compactMoney, count, Empty, Mini, Skeleton, SvgDefs, TrendChart } from "../shared/ui";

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
  if (!status) {
    return (
      <div className="widget">
        <Skeleton height={120} />
        <div style={{ height: 12 }} />
        <Skeleton height={200} />
      </div>
    );
  }

  const monthsRead = Math.min(status.steps_done, status.months);
  const percent = status.report ? 100 : Math.round((monthsRead / Math.max(1, status.months)) * 100);
  const r = status.report;
  const look = STATE_LOOK[status.state] ?? { pill: "neutral", label: status.state.replaceAll("_", " ") };

  return (
    <div className="widget">
      <SvgDefs />
      <header className="hero compact">
        <div className="head-row">
          <div>
            <div className="eyebrow"><span aria-hidden="true">◆</span> Stockroom · sales report {MOVING.has(status.state) && <span className="spinner" aria-label="Working" />}</div>
            <h1>Sales report {status.from_month} → {status.to_month}</h1>
            <p className="sub">{status.months} months · report {status.report_id.slice(0, 8)}</p>
          </div>
          <span className="spacer" />
          <span className={`pill ${look.pill}`} style={{ background: "#fff" }}>{look.label}</span>
        </div>
        {r && (
          <div className="minis">
            <Mini label="Revenue" value={r.totals.revenue} format={compactMoney} />
            <Mini label="Orders" value={r.totals.orders} format={count} />
            <Mini label="Units" value={r.totals.units} format={count} />
            {r.best_month && <div className="mini"><div className="k">Best month</div><div className="v">{r.best_month}</div></div>}
          </div>
        )}
      </header>

      <Card title="Progress" icon="⏱" action={<span className="tiny">{monthsRead} of {status.months} months read</span>}>
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Months read">
          <span style={{ width: `${percent}%`, background: status.state === "failed" || status.state === "cancelled" ? "var(--bad)" : "var(--brand-grad)" }} />
        </div>
        <p className="sub" aria-live="polite" style={{ marginTop: 8 }}>{status.current_step}{status.reason ? ` ${status.reason}` : ""}</p>
        {status.error && <p className="error" role="alert">{status.error}</p>}

        {status.state === "waiting_for_confirmation" && (
          <div className="row">
            <button type="button" className="primary" disabled={busy} onClick={() => void act("confirm_report_size", { confirm: true })}>Run the {status.months}-month report</button>
            <button type="button" disabled={busy} onClick={() => void act("confirm_report_size", { confirm: false })}>Don't run it</button>
          </div>
        )}
        {status.state === "running" && (
          <div className="row">
            <button type="button" disabled={busy} onClick={() => void act("cancel_sales_report", {})}>Cancel</button>
          </div>
        )}
        {actionError && <p className="error" role="alert">{actionError}</p>}
      </Card>

      {r && (
        <div className="grid" style={{ marginTop: 12 }}>
          {r.by_month.length > 1 && (
            <Card title="Revenue by month" icon="📈" span={12}>
              <TrendChart points={r.by_month.map((m) => ({ label: m.month, current: m.revenue, previous: null }))} currentLabel="Revenue" format={compactMoney} />
            </Card>
          )}
          <Card title="Top products" icon="📦" span={6} delay={60}>
            {r.top_products.length === 0 ? <Empty glyph="📦" title="No products sold" /> : <BarList rows={r.top_products.slice(0, 5).map((p) => ({ name: p.name, value: p.revenue, share: p.revenue / (r.totals.revenue || 1), detail: `${count(p.units)} units` }))} format={compactMoney} />}
          </Card>
          <Card title="Top customers" icon="🏪" span={6} delay={120}>
            {r.top_customers.length === 0 ? <Empty glyph="🏪" title="No customers yet" /> : <BarList rows={r.top_customers.slice(0, 5).map((c) => ({ name: c.name, value: c.revenue, share: c.revenue / (r.totals.revenue || 1), detail: `${count(c.orders)} orders` }))} format={compactMoney} />}
          </Card>
          {r.partial && <p className="tiny span-12">Some months had over 500 products or customers, so these lists may be incomplete.</p>}
        </div>
      )}
    </div>
  );
}

/** How each report state looks: a coloured pill and a plain label. */
const STATE_LOOK: Record<string, { pill: string; label: string }> = {
  waiting_for_confirmation: { pill: "warn", label: "Needs your OK" },
  running: { pill: "info", label: "Running" },
  publishing: { pill: "info", label: "Publishing" },
  waiting_for_approval: { pill: "warn", label: "Waiting for approval" },
  completed: { pill: "good", label: "✓ Ready" },
  published: { pill: "good", label: "✓ Published" },
  cancelled: { pill: "neutral", label: "Cancelled" },
  declined: { pill: "neutral", label: "Not run" },
  failed: { pill: "bad", label: "Failed" },
};

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
