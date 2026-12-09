import { applyStripeEvent } from "./billing";
import { PLANS, PLAN_IDS } from "./plans";
import { parseStripeEvent, verifyStripeSignature } from "./stripe";

// Step 20: the HTTP side of billing. The Stripe webhook, the two pages Stripe
// Checkout sends the user back to, and the public pricing, privacy and terms
// pages a directory listing links to. None of them takes a company from the
// request: the webhook finds the company from the Stripe ID we recorded, and the
// pages show nothing company-specific.

/** The webhook body is at most a few KB; anything far larger is not Stripe. */
const MAX_WEBHOOK_BYTES = 256 * 1024;

/**
 * POST /billing/stripe-webhook. Stripe calls it after a Checkout payment and on
 * every subscription change. The order matters:
 *   1. verify the signature over the RAW body (parsing first could change it);
 *   2. parse only the fields we use; refuse live-mode events (test mode only);
 *   3. apply the event (idempotent, ordered by Stripe's own event time).
 * Answers 400 for a bad signature or body (Stripe stops; nothing was applied),
 * 500 when our database failed (Stripe retries later), 200 otherwise, including
 * for events about a company this deployment doesn't know: production and
 * staging share one Stripe test account, so each sees the other's events.
 */
export async function stripeWebhook(request: Request): Promise<Response> {
  const length = Number(request.headers.get("Content-Length") ?? "0");
  if (length > MAX_WEBHOOK_BYTES) return Response.json({ error: "body too large" }, { status: 413 });
  const raw = await request.text();
  if (raw.length > MAX_WEBHOOK_BYTES) return Response.json({ error: "body too large" }, { status: 413 });

  const signature = await verifyStripeSignature(raw, request.headers.get("Stripe-Signature"));
  if (!signature.ok) {
    console.warn(JSON.stringify({ event: "stripe_webhook", outcome: "bad_signature", reason: signature.reason }));
    return Response.json({ error: "invalid signature" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "body is not JSON" }, { status: 400 });
  }
  const event = parseStripeEvent(body);
  if (!event) return Response.json({ error: "not an event this server understands" }, { status: 400 });
  if (event.kind === "live") {
    console.warn(JSON.stringify({ event: "stripe_webhook", outcome: "live_mode_refused" }));
    return Response.json({ error: "live-mode events are refused: this server runs in Stripe test mode" }, { status: 400 });
  }
  if (event.kind === "ignored") return Response.json({ received: true, outcome: "ignored" });

  try {
    const { outcome, orgId } = await applyStripeEvent(event);
    // The event ID and outcome only; never the body, a customer's email or a card.
    console.log(JSON.stringify({ event: "stripe_webhook", stripe_event: event.eventId, outcome, org_id: orgId }));
    return Response.json({ received: true, outcome });
  } catch (error) {
    console.error(JSON.stringify({ event: "stripe_webhook", stripe_event: event.eventId, outcome: "error", error: String(error) }));
    return Response.json({ error: "could not apply the event; Stripe will retry" }, { status: 500 });
  }
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function infoPage(title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Stockroom</title>
<style>
  body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;color:#1f2937;line-height:1.5}
  h1{font-size:1.5rem} h2{font-size:1.1rem;margin-top:1.6rem} table{border-collapse:collapse;width:100%}
  th,td{text-align:left;padding:.4rem .6rem;border-bottom:1px solid #e5e7eb} .muted{color:#6b7280;font-size:.9rem}
  @media (prefers-color-scheme: dark){body{background:#111827;color:#e5e7eb}th,td{border-color:#374151}.muted{color:#9ca3af}}
</style></head><body><h1>${esc(title)}</h1>${body}
<p class="muted"><a href="/pricing">Pricing</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></p>
</body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

/** Where Stripe Checkout returns after a payment. The page never decides the plan: the webhook does. */
export function billingDonePage(): Response {
  return infoPage(
    "Payment received",
    `<p>Thank you. Stripe has your payment (test mode, so no real money moved).</p>
<p>Your plan changes as soon as Stripe confirms it to Stockroom, usually within a minute. Go back to Claude or ChatGPT and ask <em>"What plan are we on?"</em> to check.</p>
<p class="muted">You can close this tab.</p>`,
  );
}

export function billingCancelledPage(): Response {
  return infoPage(
    "No change made",
    `<p>You left Stripe Checkout before paying, so nothing was charged and your plan is unchanged.</p>
<p class="muted">You can close this tab and go back to the chat.</p>`,
  );
}

export function pricingPage(): Response {
  const rows = PLAN_IDS.map((id) => {
    const p = PLANS[id];
    return `<tr><td><strong>${esc(p.name)}</strong></td><td>${p.monthlyUnits.toLocaleString("en-US")}</td><td>${p.priceUsd === 0 ? "Free" : `$${p.priceUsd} / month`}</td><td>${esc(p.blurb)}</td></tr>`;
  }).join("");
  return infoPage(
    "Stockroom sales assistant: plans",
    `<p>Stockroom's sales assistant works inside Claude and ChatGPT. Every company starts on Free. Usage is counted for the whole company each calendar month (UTC) and starts again on the 1st.</p>
<table><thead><tr><th>Plan</th><th>Units a month</th><th>Price</th><th>For</th></tr></thead><tbody>${rows}</tbody></table>
<h2>What uses a unit</h2>
<ul><li>Most calls: 1 unit.</li><li>Searches by meaning and the sales dashboard: 2 units.</li><li>A sales report: 1 unit per month it covers.</li><li>A bulk import: 1 unit plus 1 per 25 rows.</li><li>Checking your plan, and upgrading: free.</li></ul>
<p>A call that would use a large share of the month's units asks first. When the limit is reached, calls stop with a clear message until the month ends or an admin upgrades; nothing is charged by surprise.</p>
<p class="muted">Payments run on Stripe in test mode for this bootcamp build: use Stripe's test card 4242 4242 4242 4242. Only a company admin can change the plan, and payment always happens on Stripe's own page, never in the chat.</p>`,
  );
}

export function privacyPage(): Response {
  return infoPage(
    "Privacy policy",
    `<p class="muted">Stockroom sales assistant (a bootcamp build). Last updated 2026-12-10.</p>
<h2>What we keep</h2>
<ul>
<li><strong>Your account:</strong> name, email and the company you belong to, kept for sign-in.</li>
<li><strong>Your company's sales data:</strong> products, customers, orders, policies and reports that your company adds. Each company sees only its own data, enforced by the database.</li>
<li><strong>Usage and audit records:</strong> which tool was called, by whom, when and whether it succeeded, without the arguments. Used for usage limits, security and support.</li>
<li><strong>Billing:</strong> the plan, Stripe's IDs for the Checkout session, customer and subscription. Card details are handled by Stripe only and never reach this server.</li>
</ul>
<h2>What we don't do</h2>
<ul><li>We don't sell data or use it for advertising.</li><li>We don't train models on your data.</li><li>We don't pass your sign-in token to any other service.</li></ul>
<h2>Processors</h2>
<p>Cloudflare (hosting, sign-in database, AI embeddings), Neon (business database) and Stripe (payments, test mode). Each processes data only to run the service.</p>
<h2>Deleting your data</h2>
<p>A company admin can remove members at any time. To delete a company and its data, contact the operator through the repository's issue tracker; we delete it within 30 days.</p>`,
  );
}

export function termsPage(): Response {
  return infoPage(
    "Terms of use",
    `<p class="muted">Stockroom sales assistant (a bootcamp build). Last updated 2026-12-10.</p>
<ul>
<li>This is a teaching build. It runs Stripe in <strong>test mode</strong>: no real payment is taken and no paid service is promised.</li>
<li>Each company is responsible for the data it adds and for who it invites.</li>
<li>Usage limits apply per company per month as listed on the <a href="/pricing">pricing page</a>. A plan can be changed or cancelled at any time in Stripe's billing portal; a cancellation takes effect when Stripe confirms it.</li>
<li>Don't use the service to store payment cards, passwords or other secrets.</li>
<li>The service is provided as is, without warranty.</li>
</ul>`,
  );
}
