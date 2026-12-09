import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { resultText, useStockroomWidget } from "../shared/useStockroomWidget";
import { Card, count, Mini, Skeleton, SvgDefs } from "../shared/ui";

// The PlanUsage widget (step 20), for get_my_plan: the company's plan and how
// much of this month's usage is used.
//
// There is NO checkout in here, and no card field, ever. An admin's "Upgrade"
// button calls upgrade_plan through the host (as the user, so the server checks
// the role and records the Stripe session against the company), then asks the
// HOST to open Stripe's page with app.openLink: payment happens on Stripe, in
// the browser, outside the chat. The plan changes only when Stripe's webhook
// says so; "Refresh" reads it again.

interface PlanInfo {
  plan: string;
  plan_name: string;
  monthly_units: number;
  used: number;
  remaining: number;
  month: string;
  resets_on: string;
  can_upgrade: boolean;
  plans?: { id: string; name: string; monthly_units: number; price_usd: number }[];
}

function PlanUsage() {
  const { app, data, error } = useStockroomWidget<PlanInfo>("plan-usage");
  const [fresh, setFresh] = useState<PlanInfo | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const info = fresh ?? data;

  async function refresh() {
    if (!app) return;
    setBusy(true);
    try {
      const result = await app.callServerTool({ name: "get_my_plan", arguments: {} });
      if (result.isError) throw new Error(resultText(result));
      setFresh(result.structuredContent as unknown as PlanInfo);
      setNote(null);
    } catch (e) {
      setNote((e as Error).message || "Couldn't read the plan.");
    } finally {
      setBusy(false);
    }
  }

  async function upgrade(plan: string) {
    if (!app) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await app.callServerTool({ name: "upgrade_plan", arguments: { plan } });
      if (result.isError) throw new Error(resultText(result));
      const url = (result.structuredContent as { url?: string } | undefined)?.url;
      if (!url) {
        setNote(resultText(result) || "Open the payment link your assistant shows.");
        return;
      }
      // The host opens Stripe in the browser (it may ask the user first).
      await app.openLink({ url });
      setNote("Stripe opened in your browser. Finish there; your plan changes when Stripe confirms the payment. Then press Refresh.");
    } catch (e) {
      setNote((e as Error).message || "Couldn't start the upgrade.");
    } finally {
      setBusy(false);
    }
  }

  if (error) return <div className="widget"><p className="error" role="alert">{error}</p></div>;
  if (!info) return <div className="widget"><Skeleton height={140} /></div>;

  const share = info.used / Math.max(1, info.monthly_units);
  const color = share >= 1 ? "var(--bad)" : share >= 0.8 ? "var(--warn, #d97706)" : "var(--brand-grad)";
  const better = (info.plans ?? []).filter((p) => p.price_usd > 0 && p.id !== info.plan);

  return (
    <div className="widget">
      <SvgDefs />
      <header className="hero compact">
        <div className="head-row">
          <div>
            <div className="eyebrow"><span aria-hidden="true">◆</span> Stockroom · your plan</div>
            <h1>{info.plan_name}</h1>
            <p className="sub">Usage for {info.month}, counted for the whole company. It starts again on {info.resets_on}.</p>
          </div>
          <span className="spacer" />
          <button type="button" className="ghost" disabled={busy} onClick={() => void refresh()}>Refresh</button>
        </div>
        <div className="minis">
          <Mini label="Used" value={info.used} format={count} />
          <Mini label="Left" value={info.remaining} format={count} />
          <Mini label="Monthly units" value={info.monthly_units} format={count} />
        </div>
      </header>

      <Card title="This month" icon="⏱" action={<span className="tiny">{Math.round(share * 100)}% used</span>}>
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={info.monthly_units} aria-valuenow={info.used} aria-label="Usage units used this month">
          <span style={{ width: `${Math.min(100, share * 100)}%`, background: color }} />
        </div>
        {share >= 1 && <p className="error" role="alert" style={{ marginTop: 8 }}>The limit is reached: tools are paused until {info.resets_on}{info.can_upgrade ? " or an upgrade." : "."}</p>}
      </Card>

      {info.can_upgrade && better.length > 0 && (
        <Card title="Upgrade" icon="⬆">
          <p className="sub">Payment happens on Stripe's page in your browser, never in this chat.</p>
          <div className="row">
            {better.map((p) => (
              <button key={p.id} type="button" className="primary" disabled={busy} onClick={() => void upgrade(p.id)}>
                {p.name}: {count(p.monthly_units)} units, ${p.price_usd}/month
              </button>
            ))}
          </div>
        </Card>
      )}
      {note && <p className="sub" aria-live="polite">{note}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PlanUsage />
  </StrictMode>,
);
