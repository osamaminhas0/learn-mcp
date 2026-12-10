import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

// The Stockroom widget library (step 19): small parts the dashboard composes,
// and the other widgets reuse, so every screen looks and behaves the same.
// Plain SVG and CSS only (no chart library), so the page stays small and works
// inside the host's sandboxed iframe. Every name, city or product shown here is
// rendered as React text, never as HTML: text people typed can't run as code.

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/** PKR 1,234,567 */
export const money = (n: number) => `PKR ${Math.round(n).toLocaleString("en-US")}`;
/** PKR 1.23M, PKR 845K: for big headline numbers and chart axes. */
export function compactMoney(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `PKR ${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `PKR ${(n / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e4) return `PKR ${Math.round(n / 1e3)}K`;
  return money(n);
}
export const count = (n: number) => Math.round(n).toLocaleString("en-US");
export const percent = (x: number) => `${Math.round(x * 100)}%`;
const axisMoney = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : `${Math.round(n)}`);

/** Counts up to a number when it first appears or changes, for a lively first paint. */
export function useCountUp(target: number, ms = 900): number {
  const [shown, setShown] = useState(target);
  const from = useRef(0);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return setShown(target);
    const start = performance.now();
    const begin = from.current;
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(begin + (target - begin) * eased);
      if (t < 1) frame = requestAnimationFrame(tick);
      else from.current = target;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, ms]);
  return shown;
}

export const PALETTE = ["var(--palette-1)", "var(--palette-2)", "var(--palette-3)", "var(--palette-4)", "var(--palette-5)", "var(--palette-6)", "var(--palette-7)", "var(--palette-8)"];

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

/** Gradients shared by every chart on the page (SVG ids are page-wide). Render once. */
export function SvgDefs() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="sr-line" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0%" stopColor="#7c5cff" />
          <stop offset="55%" stopColor="#5b8cff" />
          <stop offset="100%" stopColor="#22c3e6" />
        </linearGradient>
        <linearGradient id="sr-area" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#6d5efc" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#22c3e6" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="sr-ring" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0%" stopColor="#7c5cff" />
          <stop offset="100%" stopColor="#22c3e6" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function Card(props: { title?: string; icon?: string; action?: ReactNode; span?: 4 | 5 | 6 | 7 | 8 | 12; className?: string; children: ReactNode; delay?: number }) {
  return (
    <section className={`card span-${props.span ?? 12} ${props.className ?? ""}`} style={{ animationDelay: `${props.delay ?? 0}ms` }} aria-label={props.title}>
      {(props.title || props.action) && (
        <div className="card-head">
          {props.icon && <span aria-hidden="true">{props.icon}</span>}
          {props.title && <h2>{props.title}</h2>}
          <span className="spacer" />
          {props.action}
        </div>
      )}
      {props.children}
    </section>
  );
}

export function Segmented<T extends string>(props: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; disabled?: boolean; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={props.label}>
      {props.options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === props.value} disabled={props.disabled} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Delta(props: { current: number; previous: number | null | undefined; label?: string }) {
  const { current, previous } = props;
  if (previous === null || previous === undefined) return <span className="pill neutral">no comparison</span>;
  if (previous === 0) return <span className="pill neutral">{current > 0 ? "new" : "flat"}</span>;
  const change = (current - previous) / Math.abs(previous);
  const cls = Math.abs(change) < 0.005 ? "neutral" : change > 0 ? "good" : "bad";
  const arrow = cls === "neutral" ? "→" : change > 0 ? "▲" : "▼";
  return (
    <span className={`pill ${cls}`} title={props.label ? `vs ${props.label}` : undefined}>
      {arrow} {Math.abs(change * 100) >= 100 ? Math.round(Math.abs(change * 100)) : Math.abs(change * 100).toFixed(1)}%
    </span>
  );
}

export function Sparkline(props: { values: number[]; color?: string }) {
  const { values } = props;
  if (values.length < 2) return null;
  const w = 120;
  const h = 30;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - (v / max) * (h - 3) - 1.5] as const);
  const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const color = props.color ?? "var(--brand)";
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={`${d} L${w},${h} L0,${h} Z`} fill={color} opacity="0.12" />
      <path d={d} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

export function KpiCard(props: { label: string; value: number; format: (n: number) => string; previous?: number | null; previousLabel?: string; color: string; spark?: number[]; delay?: number; hint?: string }) {
  const shown = useCountUp(props.value);
  return (
    <section className="card kpi span-3-kpi" style={{ animationDelay: `${props.delay ?? 0}ms` }} aria-label={props.label}>
      <div className="label"><span className="dot" style={{ background: props.color }} />{props.label}</div>
      <div className="value" aria-live="polite">{props.format(shown)}</div>
      <div className="foot">
        {props.previous !== undefined && <Delta current={props.value} previous={props.previous} label={props.previousLabel} />}
        {props.hint && <span className="tiny">{props.hint}</span>}
      </div>
      {props.spark && <Sparkline values={props.spark} color={props.color} />}
    </section>
  );
}

/** A ranked list of horizontal bars with share. Each row can be a button for a drill-down. */
export function BarList(props: { rows: { name: string; value: number; share?: number; detail?: string }[]; format: (n: number) => string; onSelect?: (name: string) => void; selected?: string | null }) {
  const max = Math.max(...props.rows.map((r) => r.value), 1);
  return (
    <div className="bars" role="list">
      {props.rows.map((r, i) => {
        const inner = (
          <>
            <span className="rank">{i + 1}</span>
            <span style={{ minWidth: 0 }}>
              <span className="name" title={r.name} style={{ display: "block" }}>{r.name}</span>
              <span className="track"><span className="fill" style={{ display: "block", width: `${Math.max(2, (r.value / max) * 100)}%`, background: PALETTE[i % PALETTE.length], animationDelay: `${i * 60}ms` }} /></span>
            </span>
            <span className="amount">
              {props.format(r.value)}
              <span className="share">{r.share !== undefined ? percent(r.share) : ""}{r.detail ? `${r.share !== undefined ? " · " : ""}${r.detail}` : ""}</span>
            </span>
          </>
        );
        return props.onSelect ? (
          <button key={r.name} role="listitem" type="button" className="bar-row clickable" aria-pressed={props.selected === r.name} onClick={() => props.onSelect!(r.name)} title={`Show the orders for ${r.name}`}>
            {inner}
          </button>
        ) : (
          <div key={r.name} role="listitem" className="bar-row">{inner}</div>
        );
      })}
    </div>
  );
}

/** Revenue over time as a gradient area, the previous period dashed, with a hover tooltip. */
export function TrendChart(props: { points: { label: string; current: number; previous: number | null }[]; currentLabel: string; previousLabel?: string | null; format: (n: number) => string }) {
  const { points } = props;
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const W = 640;
  const H = 220;
  const pad = { l: 44, r: 12, t: 12, b: 26 };
  const hasPrev = points.some((p) => p.previous !== null);
  const max = useMemo(() => {
    const m = Math.max(...points.flatMap((p) => [p.current, p.previous ?? 0]), 1);
    const step = Math.pow(10, Math.floor(Math.log10(m)));
    return Math.ceil(m / step) * step;
  }, [points]);
  if (points.length === 0) return <Empty glyph="📈" title="No data for this period" />;
  const x = (i: number) => pad.l + (points.length === 1 ? (W - pad.l - pad.r) / 2 : (i / (points.length - 1)) * (W - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const path = (key: "current" | "previous") =>
    points.map((p, i) => (p[key] === null ? "" : `${i && points[i - 1][key] !== null ? "L" : "M"}${x(i).toFixed(1)},${y(p[key] as number).toFixed(1)}`)).join(" ");
  const line = path("current");
  const area = `${line} L${x(points.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const labelEvery = Math.max(1, Math.ceil(points.length / 8));

  const onMove = (e: React.PointerEvent) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect) return;
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (points.length - 1));
    setHover(Math.min(points.length - 1, Math.max(0, i)));
  };
  const hp = hover !== null ? points[hover] : null;

  return (
    <div className="chart" ref={box} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      <div className="legend" style={{ marginBottom: 6 }}>
        <span><i style={{ background: "linear-gradient(90deg,#7c5cff,#22c3e6)" }} />{props.currentLabel}</span>
        {hasPrev && props.previousLabel && <span><i style={{ background: "var(--fg-3)" }} />{props.previousLabel}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Revenue trend, ${props.currentLabel}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid-line" x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} />
            <text className="axis" x={pad.l - 8} y={y(t) + 3.5} textAnchor="end">{axisMoney(t)}</text>
          </g>
        ))}
        {points.map((p, i) => (i % labelEvery === 0 || i === points.length - 1 ? <text key={i} className="axis" x={x(i)} y={H - 6} textAnchor="middle">{p.label}</text> : null))}
        <path className="area" d={area} />
        {hasPrev && <path className="line-prev" d={path("previous")} />}
        <path className="line" d={line} style={{ ["--len" as string]: 2000 }} />
        {hp && hover !== null && (
          <g>
            <line className="hover-line" x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} />
            {hp.previous !== null && <circle cx={x(hover)} cy={y(hp.previous)} r="3.5" fill="var(--fg-3)" />}
            <circle className="dot" cx={x(hover)} cy={y(hp.current)} r="5" />
          </g>
        )}
      </svg>
      {hp && hover !== null && (
        <div className="tooltip" style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(hp.current) / H) * 100}%` }}>
          <div className="tiny">{hp.label}</div>
          <div><b>{props.format(hp.current)}</b></div>
          {hp.previous !== null && <div className="tiny">before: {props.format(hp.previous)}</div>}
        </div>
      )}
      {/* The same numbers as a table, for screen readers. */}
      <table className="sr-only" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
        <caption>Revenue by period</caption>
        <tbody>{points.map((p) => <tr key={p.label}><th scope="row">{p.label}</th><td>{money(p.current)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

export function TargetRing(props: { fraction: number; label: string }) {
  const r = 56;
  const c = 2 * Math.PI * r;
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(Math.min(1, Math.max(0, props.fraction))));
    return () => cancelAnimationFrame(id);
  }, [props.fraction]);
  const pctShown = useCountUp(props.fraction * 100);
  return (
    <div className="ring" role="img" aria-label={`${Math.round(props.fraction * 100)}% of ${props.label}`}>
      <svg width="132" height="132" viewBox="0 0 132 132">
        <circle className="track-c" cx="66" cy="66" r={r} fill="none" strokeWidth="12" />
        <circle className="value-c" cx="66" cy="66" r={r} fill="none" strokeWidth="12" strokeDasharray={c} strokeDashoffset={c * (1 - shown)} />
      </svg>
      <div className="center">
        <b>{Math.round(pctShown)}%</b>
        <span>{props.label}</span>
      </div>
    </div>
  );
}

/** A thin bar split into coloured parts (done, failed, waiting...). */
export function Progress(props: { parts: { value: number; color: string; label: string }[]; total: number }) {
  return (
    <div className="progress" role="img" aria-label={props.parts.map((p) => `${p.value} ${p.label}`).join(", ")}>
      {props.parts.map((p) => (p.value > 0 ? <span key={p.label} style={{ width: `${(p.value / Math.max(props.total, 1)) * 100}%`, background: p.color }} title={`${p.value} ${p.label}`} /> : null))}
    </div>
  );
}

export function Empty(props: { glyph?: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="glyph" aria-hidden="true">{props.glyph ?? "✨"}</div>
      <b>{props.title}</b>
      {props.children}
    </div>
  );
}

export function Skeleton(props: { height: number; width?: string | number }) {
  return <div className="skeleton" style={{ height: props.height, width: props.width ?? "100%" }} />;
}

/** Loading placeholder shaped like a dashboard. */
export function DashboardSkeleton() {
  return (
    <div className="widget" aria-busy="true" aria-label="Loading">
      <Skeleton height={92} />
      <div className="grid" style={{ marginTop: 12 }}>
        {[0, 1, 2, 3].map((i) => <div key={i} className="span-kpi"><Skeleton height={104} /></div>)}
        <div className="span-8"><Skeleton height={240} /></div>
        <div className="span-4"><Skeleton height={240} /></div>
      </div>
    </div>
  );
}

export interface Column<T> {
  key: string;
  label: string;
  numeric?: boolean;
  value: (row: T) => string | number;
  render?: (row: T) => ReactNode;
}

/** A table whose columns sort when their header is clicked. */
export function DataTable<T>(props: { columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; initialSort?: { key: string; desc: boolean }; caption?: string; maxHeight?: number }) {
  const [sort, setSort] = useState(props.initialSort ?? null);
  const rows = useMemo(() => {
    if (!sort) return props.rows;
    const col = props.columns.find((c) => c.key === sort.key);
    if (!col) return props.rows;
    return [...props.rows].sort((a, b) => {
      const va = col.value(a);
      const vb = col.value(b);
      const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
      return sort.desc ? -cmp : cmp;
    });
  }, [props.rows, props.columns, sort]);
  const toggle = (key: string) => setSort((s) => (s?.key === key ? { key, desc: !s.desc } : { key, desc: true }));
  return (
    <div className="scroll" style={{ maxHeight: props.maxHeight ?? 380 }}>
      <table>
        {props.caption && <caption className="sub">{props.caption}</caption>}
        <thead>
          <tr>
            {props.columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className={`sortable ${c.numeric ? "num" : ""}`}
                aria-sort={sort?.key === c.key ? (sort.desc ? "descending" : "ascending") : "none"}
                tabIndex={0}
                onClick={() => toggle(c.key)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle(c.key))}
              >
                {c.label} {sort?.key === c.key ? (sort.desc ? "↓" : "↑") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={props.rowKey(r)}>
              {props.columns.map((c) => <td key={c.key} className={c.numeric ? "num" : undefined}>{c.render ? c.render(r) : c.value(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** "just now", "3 min ago", "2 h ago", "5 Dec" */
export function ago(isoTime: string, now = Date.now()): string {
  const s = Math.max(0, (now - new Date(isoTime).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = new Date(isoTime);
  return `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]}`;
}

/** Rows to CSV text. Every cell is quoted, and a leading = + - @ is neutralised so a spreadsheet never runs it as a formula. */
export function toCsv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    const s = String(v);
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\n");
}

/** Headline numbers that count up, for the compact hero. */
export function Mini(props: { label: string; value: number; format: (n: number) => string }) {
  const shown = useCountUp(props.value);
  return (
    <div className="mini">
      <div className="k">{props.label}</div>
      <div className="v">{props.format(shown)}</div>
    </div>
  );
}
