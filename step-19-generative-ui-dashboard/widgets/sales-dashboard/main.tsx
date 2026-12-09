import { Fragment, StrictMode, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { resultText, useStockroomWidget } from "../shared/useStockroomWidget";
import {
  ago, BarList, Card, compactMoney, count, DashboardSkeleton, DataTable, Empty, KpiCard, money,
  Progress, Segmented, SvgDefs, TargetRing, TrendChart, type Column,
} from "../shared/ui";

// The intent-driven sales dashboard (step 19). show_sales_dashboard decides
// WHICH panels to show (the model picked them from the user's words); this page
// lays them out and makes them interactive:
//   - change the period, compare on or off, add or remove panels: the widget
//     calls show_sales_dashboard again through the host (app.callServerTool),
//     which runs as the signed-in user, so the answer stays inside their company
//   - click a product or customer: its orders open in a drawer (list_orders)
//   - click a report: its exact state comes from get_report_status
//   - after a change, the model is told what is now on screen (updateModelContext)
// No data is fetched any other way: the iframe's sandbox blocks the network.

// The shapes of show_sales_dashboard's structuredContent (src/dashboard.ts). The
// widget can't import server code (ARCHITECTURE.md rule R6), so they are repeated.
type Totals = { orders: number; units: number; revenue: number; avg_order: number };
type Rank = { name: string; orders: number; units: number; revenue: number; share: number };
type Order = { order_ref: string; order_date: string; customer: string; city: string; lines: number; units: number; total: number; large?: boolean };
type Panel =
  | { kind: "kpis"; current: Totals; previous: Totals | null; sparkline: number[] }
  | { kind: "revenue_trend"; granularity: "day" | "month"; points: { label: string; current: number; previous: number | null }[] }
  | { kind: "top_products" | "top_customers" | "cities"; rows: Rank[]; total_revenue: number; more: number }
  | { kind: "recent_orders"; threshold: number; orders: (Order & { large: boolean })[]; matching: { orders: number; revenue: number } }
  | { kind: "target"; month: string; target: number | null; revenue: number; percent: number | null; days_elapsed: number; days_in_month: number; projected: number }
  | { kind: "draft_order"; customer_email: string | null; lines: { product: string; quantity: number }[]; updated_at: string | null }
  | { kind: "imports"; items: { import_id: string; started_at: string; total: number; done: number; failed: number; refused: number; waiting: number; state: "running" | "finished" }[] }
  | { kind: "reports"; items: { report_id: string; from_month: string; to_month: string; months: number; started_at: string; state: string; steps_done: number }[] };
type PanelKind = Panel["kind"];
interface Dashboard {
  title: string;
  period: { preset: Preset; from: string; to: string; label: string; so_far: boolean };
  previous: { from: string; to: string; label: string } | null;
  data_range: { from: string; to: string } | null;
  currency: string;
  panels: Panel[];
  generated_at: string;
}
type Preset = "this_month" | "last_month" | "this_quarter" | "last_quarter" | "year_to_date" | "last_year" | "last_12_months" | "all_time" | "custom";

const PRESETS: { value: Preset; label: string }[] = [
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "this_quarter", label: "This qtr" },
  { value: "last_quarter", label: "Last qtr" },
  { value: "year_to_date", label: "YTD" },
  { value: "last_12_months", label: "12 months" },
  { value: "all_time", label: "All time" },
];

const PANEL_INFO: Record<PanelKind, { title: string; icon: string; span: number }> = {
  kpis: { title: "Headline numbers", icon: "◆", span: 12 },
  revenue_trend: { title: "Revenue trend", icon: "📈", span: 8 },
  target: { title: "Monthly target", icon: "🎯", span: 4 },
  top_products: { title: "Top products", icon: "📦", span: 6 },
  top_customers: { title: "Top customers", icon: "🏪", span: 6 },
  cities: { title: "Sales by city", icon: "📍", span: 6 },
  recent_orders: { title: "Recent orders", icon: "🧾", span: 12 },
  draft_order: { title: "My draft order", icon: "📝", span: 6 },
  imports: { title: "Bulk imports", icon: "⇪", span: 6 },
  reports: { title: "Sales reports", icon: "📊", span: 6 },
};
const ALL_PANELS = Object.keys(PANEL_INFO) as PanelKind[];
const MAX_PANELS = 6;

/** Grid spans so every row is full: a panel left alone in a row stretches to fill it. */
function layout(kinds: PanelKind[]): number[] {
  const spans = kinds.map((k) => PANEL_INFO[k].span);
  let used = 0;
  for (let i = 0; i < spans.length; i++) {
    if (used + spans[i] > 12) {
      if (kinds[i - 1] !== "kpis") spans[i - 1] += 12 - used; // close the previous row
      used = 0;
    }
    used += spans[i];
  }
  if (spans.length && kinds[spans.length - 1] !== "kpis") spans[spans.length - 1] += 12 - used;
  return spans;
}

/** The index of the last panel in the grid row that panel `i` sits in. */
function rowEnd(spans: number[], i: number): number {
  let used = 0;
  let end = 0;
  for (let j = 0; j < spans.length; j++) {
    if (used + spans[j] > 12) used = 0;
    used += spans[j];
    if (j >= i) {
      end = j;
      if (used >= 12 || j === spans.length - 1 || used + spans[j + 1] > 12) return end;
    }
  }
  return spans.length - 1;
}

const REPORT_PILL: Record<string, [string, string]> = {
  in_progress: ["info", "In progress"],
  running: ["info", "Running"],
  waiting_for_confirmation: ["warn", "Needs a yes"],
  ready_for_approval: ["warn", "Ready for approval"],
  waiting_for_approval: ["warn", "Ready for approval"],
  publishing: ["info", "Publishing"],
  published: ["good", "Published"],
  refused: ["bad", "Refused"],
  expired: ["neutral", "Expired"],
  cancelled: ["neutral", "Cancelled"],
  failed: ["bad", "Failed"],
};

interface Args {
  period: Preset;
  from?: string;
  to?: string;
  panels: PanelKind[];
  title?: string;
  compare: boolean;
}

type Drill =
  | { type: "product" | "customer"; name: string; orders: Order[]; next: string | null; matching: { orders: number; revenue: number } | null; loading: boolean; error: string | null }
  | { type: "report"; name: string; status: Record<string, unknown> | null; loading: boolean; error: string | null };

function App() {
  const { app, data, input, error } = useStockroomWidget<Dashboard>("sales-dashboard");
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [args, setArgs] = useState<Args | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [customizing, setCustomizing] = useState(false);
  const [drill, setDrill] = useState<Drill | null>(null);
  const [drillAt, setDrillAt] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const drawerRef = useRef<HTMLDivElement>(null);

  // The first result comes from the model's own call.
  useEffect(() => {
    if (!data) return;
    setDash(data);
    setArgs({
      period: data.period.preset,
      from: data.period.preset === "custom" ? data.period.from : undefined,
      to: data.period.preset === "custom" ? data.period.to : undefined,
      panels: data.panels.map((p) => p.kind),
      title: typeof input.title === "string" ? input.title : undefined,
      compare: input.compare !== false,
    });
  }, [data, input]);

  // "updated 2 min ago" stays true.
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const flash = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(null), 2200);
  };

  const caps = app?.getHostCapabilities();
  const context = app?.getHostContext();
  const canFullscreen = context?.availableDisplayModes?.includes("fullscreen") ?? false;
  const [mode, setMode] = useState<string>("inline");

  /** Tells the model what the user is now looking at, so a follow-up question is about this screen. */
  const tellModel = useCallback(
    async (d: Dashboard) => {
      if (!app || !caps?.updateModelContext) return;
      const kpi = d.panels.find((p) => p.kind === "kpis") as Extract<Panel, { kind: "kpis" }> | undefined;
      const text =
        `The user changed the sales dashboard in the widget. It now shows ${d.period.label}` +
        `${d.previous ? ` compared with ${d.previous.label}` : ""}, panels: ${d.panels.map((p) => p.kind).join(", ")}.` +
        (kpi ? ` Revenue ${money(kpi.current.revenue)} from ${kpi.current.orders} orders.` : "");
      try {
        await app.updateModelContext({ content: [{ type: "text", text }] });
      } catch {
        /* Not every host accepts it; the dashboard works the same without. */
      }
    },
    [app, caps?.updateModelContext],
  );

  const reload = useCallback(
    async (next: Args, quiet = false) => {
      if (!app) return;
      // A quiet refresh (an import still running) updates the numbers in place, without dimming the page.
      if (!quiet) setBusy(true);
      setProblem(null);
      try {
        const result = await app.callServerTool({ name: "show_sales_dashboard", arguments: { ...next } });
        if (result.isError) throw new Error(resultText(result) || "The dashboard could not be refreshed.");
        const d = result.structuredContent as unknown as Dashboard;
        setDash(d);
        setArgs(next);
        if (!quiet) {
          setDrill(null);
          void tellModel(d);
        }
      } catch (e) {
        setProblem(e instanceof Error ? e.message : "The dashboard could not be refreshed.");
      } finally {
        setBusy(false);
      }
    },
    [app, tellModel],
  );

  // While an import is still running, refresh quietly every 5 seconds (up to 2 minutes).
  const running = dash?.panels.some((p) => p.kind === "imports" && p.items.some((i) => i.state === "running")) ?? false;
  const polls = useRef(0);
  useEffect(() => {
    if (!running || !args || polls.current >= 24) return;
    const id = setTimeout(() => {
      polls.current += 1;
      void reload(args, true);
    }, 5000);
    return () => clearTimeout(id);
  }, [running, args, dash, reload]);

  const openOrders = async (type: "product" | "customer", name: string, cursor?: string) => {
    if (!app || !dash) return;
    setDrill((d) => (cursor && d && d.type === type ? { ...d, loading: true } : { type, name, orders: [], next: null, matching: null, loading: true, error: null }));
    try {
      const result = await app.callServerTool({
        name: "list_orders",
        arguments: { [type]: name, from: dash.period.from, to: dash.period.to, limit: 10, ...(cursor ? { cursor } : {}) },
      });
      if (result.isError) throw new Error(resultText(result) || "Couldn't load the orders.");
      const page = result.structuredContent as { orders: Order[]; nextCursor: string | null; matching: { orders: number; revenue: number } };
      setDrill((d) => ({
        type, name, loading: false, error: null, next: page.nextCursor, matching: page.matching,
        orders: cursor && d && d.type === type ? [...d.orders, ...page.orders] : page.orders,
      }));
    } catch (e) {
      setDrill({ type, name, orders: [], next: null, matching: null, loading: false, error: e instanceof Error ? e.message : "Couldn't load the orders." });
    }
    setTimeout(() => drawerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50);
  };

  const openReport = async (reportId: string, label: string) => {
    if (!app) return;
    setDrill({ type: "report", name: label, status: null, loading: true, error: null });
    try {
      const result = await app.callServerTool({ name: "get_report_status", arguments: { report_id: reportId } });
      if (result.isError) throw new Error(resultText(result) || "Couldn't read the report.");
      setDrill({ type: "report", name: label, status: result.structuredContent as Record<string, unknown>, loading: false, error: null });
    } catch (e) {
      setDrill({ type: "report", name: label, status: null, loading: false, error: e instanceof Error ? e.message : "Couldn't read the report." });
    }
    setTimeout(() => drawerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50);
  };

  const ask = async (text: string) => {
    if (!app || !caps?.message) return;
    try {
      const r = await app.sendMessage({ role: "user", content: [{ type: "text", text }] });
      if (r.isError) flash("The chat didn't accept the message.");
    } catch {
      flash("The chat didn't accept the message.");
    }
  };

  const toggleFullscreen = async () => {
    if (!app) return;
    const want = mode === "fullscreen" ? "inline" : "fullscreen";
    try {
      const r = await app.requestDisplayMode({ mode: want });
      setMode(r.mode);
    } catch {
      flash("This chat app can't show it full screen.");
    }
  };

  const exportCsv = async () => {
    if (!app || !dash) return;
    const rows: string[][] = [["panel", "name", "orders", "units", "revenue"]];
    for (const p of dash.panels) {
      if (p.kind === "top_products" || p.kind === "top_customers" || p.kind === "cities") for (const r of p.rows) rows.push([p.kind, r.name, String(r.orders), String(r.units), String(r.revenue)]);
      if (p.kind === "recent_orders") for (const o of p.orders) rows.push(["recent_orders", `${o.order_ref} ${o.customer}`, "1", String(o.units), String(o.total)]);
      if (p.kind === "revenue_trend") for (const pt of p.points) rows.push(["revenue_trend", pt.label, "", "", String(pt.current)]);
      if (p.kind === "kpis") rows.push(["kpis", dash.period.label, String(p.current.orders), String(p.current.units), String(p.current.revenue)]);
    }
    // Quote every cell, and neutralise a leading = + - @ so a spreadsheet never runs a name as a formula.
    const cell = (v: string) => `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
    const csv = rows.map((r) => r.map(cell).join(",")).join("\n");
    try {
      const r = await app.downloadFile({ contents: [{ type: "resource", resource: { uri: `file:///stockroom-dashboard-${dash.period.from}.csv`, mimeType: "text/csv", text: csv } }] });
      if (r.isError) flash("The download was cancelled.");
    } catch {
      flash("This chat app can't download files.");
    }
  };

  if (error && !dash) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!dash || !args) return <DashboardSkeleton />;

  const kinds = dash.panels.map((p) => p.kind);
  const spans = layout(kinds);
  const noData = dash.data_range && (dash.period.to <= dash.data_range.from || dash.period.from >= dash.data_range.to);
  const latestMonth = dash.data_range ? (() => {
    const last = new Date(`${dash.data_range.to}T00:00:00Z`);
    last.setUTCDate(last.getUTCDate() - 1);
    const from = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), 1));
    const to = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 1));
    return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
  })() : null;

  const togglePanel = (k: PanelKind) => {
    const has = args.panels.includes(k);
    if (!has && args.panels.length >= MAX_PANELS) return flash(`At most ${MAX_PANELS} panels: remove one first.`);
    if (has && args.panels.length === 1) return flash("Keep at least one panel.");
    void reload({ ...args, panels: has ? args.panels.filter((p) => p !== k) : [...args.panels, k] });
  };

  return (
    <div className="widget">
      <SvgDefs />
      <header className="hero">
        <div className="eyebrow"><span aria-hidden="true">◆</span> Stockroom · live sales {busy && <span className="spinner" aria-label="Updating" />}</div>
        <h1>{dash.title}</h1>
        <p className="sub">
          {dash.period.label}
          {dash.previous ? ` · compared with ${dash.previous.label}` : ""}
        </p>
        <div className="controls">
          <Segmented
            label="Period"
            options={dash.period.preset === "custom" ? [{ value: "custom" as Preset, label: "Custom" }, ...PRESETS] : PRESETS}
            value={args.period}
            disabled={busy}
            onChange={(p) => p !== "custom" && void reload({ ...args, period: p, from: undefined, to: undefined })}
          />
          <button type="button" aria-pressed={args.compare} disabled={busy} onClick={() => void reload({ ...args, compare: !args.compare })}>
            {args.compare ? "◑ Comparing" : "○ Compare"}
          </button>
          <button type="button" aria-expanded={customizing} onClick={() => setCustomizing((c) => !c)}>⚙ Panels</button>
          <span className="spacer" />
          <button type="button" className="icon" title="Refresh" aria-label="Refresh" disabled={busy} onClick={() => void reload(args)}>↻</button>
          {caps?.downloadFile && <button type="button" className="icon" title="Download CSV" aria-label="Download CSV" onClick={() => void exportCsv()}>⇩</button>}
          {canFullscreen && <button type="button" className="icon" title={mode === "fullscreen" ? "Exit full screen" : "Full screen"} aria-label="Toggle full screen" onClick={() => void toggleFullscreen()}>{mode === "fullscreen" ? "⤡" : "⤢"}</button>}
        </div>
      </header>

      {customizing && (
        <Card title="Choose panels" icon="⚙" action={<span className="tiny">{args.panels.length} of {MAX_PANELS}</span>}>
          <div className="chips">
            {ALL_PANELS.map((k) => (
              <button key={k} type="button" className="chip" aria-pressed={args.panels.includes(k)} disabled={busy} onClick={() => togglePanel(k)}>
                {PANEL_INFO[k].icon} {PANEL_INFO[k].title}
              </button>
            ))}
          </div>
        </Card>
      )}

      {problem && <p className="error" role="alert">{problem}</p>}

      {noData && (
        <Card>
          <Empty glyph="🗓" title="No orders in this period">
            <span className="tiny">Your orders run from {dash.data_range!.from} to {dash.data_range!.to}.</span>
            <div className="row" style={{ justifyContent: "center" }}>
              {latestMonth && <button className="primary" type="button" onClick={() => void reload({ ...args, period: "custom", ...latestMonth })}>Show the latest month</button>}
              <button type="button" onClick={() => void reload({ ...args, period: "all_time", from: undefined, to: undefined })}>Show all time</button>
            </div>
          </Empty>
        </Card>
      )}

      <div className="grid" style={{ marginTop: 12, opacity: busy ? 0.6 : 1, transition: "opacity 0.2s" }}>
        {dash.panels.map((p, i) => (
          <Fragment key={p.kind}>
            <PanelView
              panel={p}
              span={spans[i]}
              delay={i * 70}
              dash={dash}
              selected={drill && drill.type !== "report" ? drill.name : null}
              onDrill={(type, name) => (setDrillAt(i), void openOrders(type, name))}
              onReport={(id, label) => (setDrillAt(i), void openReport(id, label))}
              onAsk={caps?.message ? (t) => void ask(t) : undefined}
            />
            {/* The details open right under the row of the panel that was clicked. */}
            {drill && i === rowEnd(spans, drillAt) && (
              <div className="span-12">
                <div className="drawer" ref={drawerRef} role="region" aria-label="Details">
                  <div className="card-head">
                    <h2>{drill.type === "report" ? `Report ${drill.name}` : `Orders · ${drill.name}`}</h2>
                    <span className="spacer" />
                    <button type="button" className="ghost" onClick={() => setDrill(null)} aria-label="Close details">✕</button>
                  </div>
                  {drill.error && <p className="error" role="alert">{drill.error}</p>}
                  {drill.type !== "report" ? (
                    <>
                      {drill.matching && <p className="sub">{count(drill.matching.orders)} orders worth {money(drill.matching.revenue)} in {dash.period.label}</p>}
                      {drill.orders.length > 0 && <OrdersTable orders={drill.orders} threshold={null} />}
                      <div className="row">
                        {drill.next && <button type="button" disabled={drill.loading} onClick={() => void openOrders(drill.type, drill.name, drill.next!)}>Load more</button>}
                        {drill.loading && <span className="spinner" aria-label="Loading" />}
                      </div>
                    </>
                  ) : (
                    <ReportDetail drill={drill} />
                  )}
                </div>
              </div>
            )}
          </Fragment>
        ))}
      </div>

      <div className="footer">
        <span className="pill info">🔒 Your company only</span>
        <span>Updated {ago(dash.generated_at)}</span>
        <span>·</span>
        <span>{dash.period.from} → {dash.period.to} (to is exclusive)</span>
        <span className="spacer" />
        {caps?.message && <button type="button" className="ghost" onClick={() => void ask(`Explain the ${dash.title} dashboard for ${dash.period.label}: what stands out, and what should I do next?`)}>✨ Ask for insights</button>}
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function PanelView(props: {
  panel: Panel; span: number; delay: number; dash: Dashboard; selected: string | null;
  onDrill: (type: "product" | "customer", name: string) => void;
  onReport: (id: string, label: string) => void;
  onAsk?: (text: string) => void;
}): ReactNode {
  const { panel: p, dash } = props;
  const info = PANEL_INFO[p.kind];
  const span = props.span as 4 | 5 | 6 | 7 | 8 | 12;

  switch (p.kind) {
    case "kpis": {
      const prev = p.previous;
      const label = dash.previous?.label;
      return (
        <>
          <KpiCard label="Revenue" value={p.current.revenue} format={compactMoney} previous={prev ? prev.revenue : undefined} previousLabel={label} color="var(--palette-1)" spark={p.sparkline} delay={props.delay} hint={money(p.current.revenue)} />
          <KpiCard label="Orders" value={p.current.orders} format={count} previous={prev ? prev.orders : undefined} previousLabel={label} color="var(--palette-2)" delay={props.delay + 60} />
          <KpiCard label="Units sold" value={p.current.units} format={count} previous={prev ? prev.units : undefined} previousLabel={label} color="var(--palette-3)" delay={props.delay + 120} />
          <KpiCard label="Avg order" value={p.current.avg_order} format={compactMoney} previous={prev ? prev.avg_order : undefined} previousLabel={label} color="var(--palette-4)" delay={props.delay + 180} />
        </>
      );
    }
    case "revenue_trend":
      return (
        <Card title={`${info.title} · by ${p.granularity}`} icon={info.icon} span={span} delay={props.delay}>
          <TrendChart points={p.points} currentLabel={dash.period.label} previousLabel={dash.previous?.label} format={money} />
        </Card>
      );
    case "top_products":
    case "top_customers":
    case "cities": {
      const drill = p.kind === "top_products" ? "product" : p.kind === "top_customers" ? "customer" : null;
      return (
        <Card title={info.title} icon={info.icon} span={span} delay={props.delay} action={p.more ? <span className="tiny">+{p.more} more</span> : undefined}>
          {p.rows.length === 0 ? (
            <Empty glyph={info.icon} title="Nothing sold in this period" />
          ) : (
            <BarList
              rows={p.rows.map((r) => ({ name: r.name, value: r.revenue, share: r.share, detail: `${count(r.orders)} orders` }))}
              format={compactMoney}
              selected={props.selected}
              onSelect={drill ? (name) => props.onDrill(drill, name) : undefined}
            />
          )}
          {drill && p.rows.length > 0 && <p className="tiny" style={{ margin: "10px 0 0" }}>Click a {drill} to see its orders.</p>}
        </Card>
      );
    }
    case "recent_orders":
      return (
        <Card
          title={info.title}
          icon={info.icon}
          span={span}
          delay={props.delay}
          action={<span className="tiny">{count(p.matching.orders)} orders · {compactMoney(p.matching.revenue)} in the period</span>}
        >
          {p.orders.length === 0 ? <Empty glyph="🧾" title="No orders in this period" /> : <OrdersTable orders={p.orders} threshold={p.threshold} />}
          {p.orders.some((o) => o.large) && <p className="tiny" style={{ margin: "8px 0 0" }}>⚑ Large: at or above {money(p.threshold)} (company settings), may need a sign-off.</p>}
        </Card>
      );
    case "target": {
      if (p.target === null) {
        return (
          <Card title={info.title} icon={info.icon} span={span} delay={props.delay}>
            <Empty glyph="🎯" title="No monthly target yet">
              <span className="tiny">{compactMoney(p.revenue)} so far in {p.month}. An admin can set a target in the company playbook.</span>
              {props.onAsk && <button type="button" onClick={() => props.onAsk!("Set our monthly sales target in the company playbook.")}>Set a target</button>}
            </Empty>
          </Card>
        );
      }
      const onPace = p.projected >= p.target;
      const gap = Math.max(0, p.target - p.revenue);
      const daysLeft = p.days_in_month - p.days_elapsed;
      return (
        <Card title={`${info.title} · ${p.month}`} icon={info.icon} span={span} delay={props.delay}>
          <div className="ring-wrap">
            <TargetRing fraction={p.percent ?? 0} label="of target" />
            <div className="stats">
              <div className="stat"><span>Revenue</span><b>{compactMoney(p.revenue)}</b></div>
              <div className="stat"><span>Target</span><b>{compactMoney(p.target)}</b></div>
              <div className="stat"><span>{daysLeft > 0 ? "On pace for" : "Month total"}</span><b>{compactMoney(p.projected)}</b></div>
              <div>
                {p.revenue >= p.target ? <span className="pill good">✓ Target reached</span> : onPace ? <span className="pill good">▲ On track</span> : <span className="pill warn">{compactMoney(gap)} to go{daysLeft > 0 ? ` · ${daysLeft} days left` : ""}</span>}
              </div>
            </div>
          </div>
        </Card>
      );
    }
    case "draft_order": {
      const empty = !p.customer_email && p.lines.length === 0;
      return (
        <Card title={info.title} icon={info.icon} span={span} delay={props.delay} action={!empty ? <span className="pill warn">Not saved</span> : undefined}>
          {empty ? (
            <Empty glyph="📝" title="No draft order">
              {props.onAsk && <button type="button" onClick={() => props.onAsk!("Start a draft order for me.")}>Start a draft</button>}
            </Empty>
          ) : (
            <>
              <p className="sub">For <b>{p.customer_email ?? "no customer yet"}</b>{p.updated_at ? ` · changed ${ago(p.updated_at)}` : ""}</p>
              {p.lines.map((l) => (
                <div className="draft-line" key={l.product}><span>{l.product}</span><b>× {count(l.quantity)}</b></div>
              ))}
              {props.onAsk && (
                <div className="row" style={{ marginTop: 10 }}>
                  <button type="button" className="primary" onClick={() => props.onAsk!("Review my draft order with me and submit it if it looks right.")}>Review & submit</button>
                </div>
              )}
            </>
          )}
        </Card>
      );
    }
    case "imports":
      return (
        <Card title={info.title} icon={info.icon} span={span} delay={props.delay}>
          {p.items.length === 0 ? (
            <Empty glyph="⇪" title="No imports yet" />
          ) : (
            <div className="status-list">
              {p.items.map((im) => (
                <div className="status-item" key={im.import_id}>
                  <div className="top">
                    <b className="tabular">{im.import_id.slice(0, 8)}</b>
                    <span className="tiny">{ago(im.started_at)}</span>
                    <span className="spacer" />
                    {im.state === "running" ? <span className="pill info"><span className="live" /> Running</span> : im.failed + im.refused ? <span className="pill warn">Done with problems</span> : <span className="pill good">✓ Done</span>}
                  </div>
                  <Progress total={im.total} parts={[
                    { value: im.done, color: "var(--good)", label: "imported" },
                    { value: im.failed, color: "var(--bad)", label: "failed" },
                    { value: im.refused, color: "var(--warn)", label: "refused" },
                  ]} />
                  <span className="tiny">{im.done} of {im.total} imported{im.failed ? ` · ${im.failed} failed` : ""}{im.refused ? ` · ${im.refused} refused` : ""}{im.waiting ? ` · ${im.waiting} waiting` : ""}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      );
    case "reports":
      return (
        <Card title={info.title} icon={info.icon} span={span} delay={props.delay}>
          {p.items.length === 0 ? (
            <Empty glyph="📊" title="No reports yet">
              {props.onAsk && <button type="button" onClick={() => props.onAsk!("Build a sales report for the last 6 months.")}>Build a report</button>}
            </Empty>
          ) : (
            <div className="status-list">
              {p.items.map((r, i) => {
                const [cls, label] = REPORT_PILL[r.state] ?? ["neutral", r.state];
                const name = r.months === 1 ? r.from_month : `${r.from_month} → ${r.to_month}`;
                return (
                  <button type="button" className="status-item" key={r.report_id} onClick={() => props.onReport(r.report_id, name)} title="Show this report's status" style={{ animationDelay: `${i * 50}ms` }}>
                    <div className="top">
                      <b>{name}</b>
                      <span className="tiny">{r.months} month{r.months === 1 ? "" : "s"} · {ago(r.started_at)}</span>
                      <span className="spacer" />
                      <span className={`pill ${cls}`}>{r.state === "in_progress" && <span className="live" />}{label}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Card>
      );
  }
}

function OrdersTable(props: { orders: Order[]; threshold: number | null }) {
  const columns: Column<Order>[] = [
    { key: "order_ref", label: "Order", value: (o) => o.order_ref, render: (o) => <span className="tabular">{o.large ? "⚑ " : ""}{o.order_ref}</span> },
    { key: "order_date", label: "Date", value: (o) => o.order_date },
    { key: "customer", label: "Customer", value: (o) => o.customer, render: (o) => <span title={`${o.customer}, ${o.city}`}>{o.customer}<span className="tiny"> · {o.city}</span></span> },
    { key: "units", label: "Units", numeric: true, value: (o) => o.units },
    { key: "total", label: "Total", numeric: true, value: (o) => o.total, render: (o) => (o.large ? <span className="pill warn">{money(o.total)}</span> : money(o.total)) },
  ];
  return <DataTable columns={columns} rows={props.orders} rowKey={(o) => o.order_ref} maxHeight={320} />;
}

function ReportDetail(props: { drill: Extract<Drill, { type: "report" }> }) {
  const s = props.drill.status as null | {
    state: string; current_step: string; steps_done: number; steps_total: number; reason: string | null;
    report: { totals: { orders: number; units: number; revenue: number }; best_month: string | null; top_products: { name: string; revenue: number }[] } | null;
  };
  if (props.drill.loading || !s) return <div className="row"><span className="spinner" aria-label="Loading" /> <span className="muted">Reading the report…</span></div>;
  const [cls, label] = REPORT_PILL[s.state] ?? ["neutral", s.state];
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div className="row"><span className={`pill ${cls}`}>{label}</span><span className="muted">{s.current_step}{s.reason ? ` ${s.reason}` : ""}</span></div>
      <Progress total={s.steps_total} parts={[{ value: s.steps_done, color: "var(--brand)", label: "steps done" }]} />
      {s.report && (
        <>
          <div className="grid">
            <div className="span-4 card kpi"><div className="label">Revenue</div><div className="value">{compactMoney(s.report.totals.revenue)}</div></div>
            <div className="span-4 card kpi"><div className="label">Orders</div><div className="value">{count(s.report.totals.orders)}</div></div>
            <div className="span-4 card kpi"><div className="label">Best month</div><div className="value">{s.report.best_month ?? "–"}</div></div>
          </div>
          <BarList rows={s.report.top_products.slice(0, 5).map((p) => ({ name: p.name, value: p.revenue }))} format={compactMoney} />
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
