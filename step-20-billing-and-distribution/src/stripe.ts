import { env } from "cloudflare:workers";
import { z } from "zod";
import type { PaidPlanId } from "./plans";

// Step 20: the ONE file that talks to Stripe, and the only file that reads the
// Stripe secrets (architecture rule R4). Plain fetch against Stripe's REST API,
// no SDK: two calls and one signature check don't need a dependency.
//
// Stripe runs in TEST MODE only: a live key ("sk_live_") is refused here, so a
// mistake in a secret can never charge a real card.
//
// What never happens here: no card number, no payment detail, no checkout page.
// Payment happens on Stripe's own pages (Checkout, the customer portal), reached
// by a URL the user opens outside the chat.

const API = "https://api.stripe.com/v1";

/** How old a signed webhook may be (Stripe's own default tolerance). */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

export class StripeProblem extends Error {}

function secretKey(): string {
  const key = env.STRIPE_SECRET_KEY as string | undefined;
  if (!key) throw new StripeProblem("Billing is not set up on this server yet (no Stripe key).");
  if (!key.startsWith("sk_test_")) throw new StripeProblem("Billing refuses to run: this server only accepts a Stripe TEST key.");
  return key;
}

/** Stripe's API takes form-encoded bodies with bracketed keys: line_items[0][price]=... */
async function stripePost<T>(path: string, form: Record<string, string>): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${secretKey()}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const body = (await response.json().catch(() => ({}))) as { error?: { type?: string } } & T;
  if (!response.ok) {
    // Only Stripe's error TYPE goes to the logs: its message can quote what we sent.
    console.error(JSON.stringify({ event: "stripe_api_error", path, status: response.status, type: body.error?.type ?? "unknown" }));
    throw new StripeProblem("Stripe could not start the payment page just now. Try again in a minute.");
  }
  return body;
}

/** The Stripe Price for each paid plan, set per environment in wrangler.jsonc. */
export function priceFor(plan: PaidPlanId): string {
  const price = (plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM) as string | undefined;
  if (!price) throw new StripeProblem(`The ${plan} plan has no Stripe price on this server yet.`);
  return price;
}

/** The plan a Stripe Price sells, or null for a price that isn't one of ours. */
export function planForPrice(price: string | null | undefined): PaidPlanId | null {
  if (!price) return null;
  if (price === env.STRIPE_PRICE_PRO) return "pro";
  if (price === env.STRIPE_PRICE_TEAM) return "team";
  return null;
}

export interface CheckoutSession {
  id: string;
  url: string;
  expiresAt: string;
}

/**
 * A Stripe Checkout session for one paid plan. It carries NO company and NO
 * metadata we would trust later: the webhook finds the company from the session
 * ID we record in Neon (src/billing.ts), never from anything in the event.
 */
export async function createCheckoutSession(plan: PaidPlanId, returnBase: string, customer: string | null): Promise<CheckoutSession> {
  const form: Record<string, string> = {
    mode: "subscription",
    "line_items[0][price]": priceFor(plan),
    "line_items[0][quantity]": "1",
    success_url: `${returnBase}/billing/done?session={CHECKOUT_SESSION_ID}`,
    cancel_url: `${returnBase}/billing/cancelled`,
    // 30 minutes (Stripe's minimum): an old link stops working soon.
    expires_at: String(Math.floor(Date.now() / 1000) + 30 * 60),
  };
  if (customer) form.customer = customer;
  const session = await stripePost<{ id: string; url: string; expires_at: number }>("/checkout/sessions", form);
  return { id: session.id, url: session.url, expiresAt: new Date(session.expires_at * 1000).toISOString() };
}

/** A customer-portal link, where a paying company changes or cancels its plan on Stripe's page. */
export async function createPortalSession(customer: string, returnBase: string): Promise<{ url: string }> {
  const form: Record<string, string> = { customer, return_url: `${returnBase}/billing/done` };
  // The portal configuration npm run stripe:setup made (Pro <-> Team, cancel).
  const configuration = env.STRIPE_PORTAL_CONFIG as string | undefined;
  if (configuration && /^bpc_[A-Za-z0-9]+$/.test(configuration)) form.configuration = configuration;
  const portal = await stripePost<{ url: string }>("/billing_portal/sessions", form);
  return { url: portal.url };
}

// ---------------------------------------------------------------------------
// Webhooks.

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Constant-time comparison, so the check doesn't leak how much of a signature matched. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Checks the Stripe-Signature header: "t=<unix seconds>,v1=<hex HMAC-SHA256 of
 * `${t}.${rawBody}`>". Any v1 may match (Stripe sends two while a secret rolls).
 * Refuses a missing or wrong signature and anything older than the tolerance, so
 * a captured webhook can't be replayed later. `secret` defaults to the Wrangler
 * secret; tests pass their own.
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  now = Date.now(),
  secret = env.STRIPE_WEBHOOK_SECRET as string | undefined,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!secret) return { ok: false, reason: "no webhook secret configured" };
  if (!header) return { ok: false, reason: "no Stripe-Signature header" };
  const parts = header.split(",").map((p) => p.split("=", 2) as [string, string]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isInteger(t) || !signatures.length) return { ok: false, reason: "malformed Stripe-Signature header" };
  if (Math.abs(now / 1000 - t) > SIGNATURE_TOLERANCE_SECONDS) return { ok: false, reason: "signature timestamp outside the tolerance" };
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${rawBody}`)));
  return signatures.some((s) => sameText(s, expected)) ? { ok: true } : { ok: false, reason: "signature does not match" };
}

/** Signs a body the way Stripe does. Used by the tests and the local webhook script. */
export async function signStripePayload(rawBody: string, secret: string, timestampSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `t=${timestampSeconds},v1=${hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestampSeconds}.${rawBody}`)))}`;
}

// Only the fields we use, checked like any other input. Everything else in the
// event (metadata above all) is ignored.
const idOrObject = z.union([z.string(), z.object({ id: z.string() })]).nullish().transform((v) => (v == null ? null : typeof v === "string" ? v : v.id));

const checkoutCompleted = z.object({
  id: z.string().regex(/^evt_/),
  created: z.number().int(),
  livemode: z.literal(false),
  type: z.literal("checkout.session.completed"),
  data: z.object({
    object: z.object({
      id: z.string().regex(/^cs_/),
      mode: z.string(),
      status: z.string().nullish(),
      payment_status: z.string(),
      subscription: idOrObject,
      customer: idOrObject,
    }),
  }),
});

const subscriptionChanged = z.object({
  id: z.string().regex(/^evt_/),
  created: z.number().int(),
  livemode: z.literal(false),
  type: z.enum(["customer.subscription.updated", "customer.subscription.deleted"]),
  data: z.object({
    object: z.object({
      id: z.string().regex(/^sub_/),
      status: z.string(),
      customer: idOrObject,
      items: z.object({ data: z.array(z.object({ price: z.object({ id: z.string() }) })) }),
    }),
  }),
});

export type StripeEvent =
  | { kind: "checkout"; eventId: string; created: number; sessionId: string; paid: boolean; subscription: string | null; customer: string | null }
  | { kind: "subscription"; eventId: string; created: number; type: "customer.subscription.updated" | "customer.subscription.deleted"; subscription: string; status: string; customer: string | null; price: string | null }
  | { kind: "ignored"; eventId: string; type: string }
  | { kind: "live" };

/** Reads a verified webhook body into the few shapes we act on. Live-mode events are refused. */
export function parseStripeEvent(body: unknown): StripeEvent | null {
  const base = z.object({ id: z.string(), type: z.string(), livemode: z.boolean() }).safeParse(body);
  if (!base.success) return null;
  if (base.data.livemode) return { kind: "live" };
  if (base.data.type === "checkout.session.completed") {
    const e = checkoutCompleted.safeParse(body);
    if (!e.success) return null;
    const s = e.data.data.object;
    return { kind: "checkout", eventId: e.data.id, created: e.data.created, sessionId: s.id, paid: s.mode === "subscription" && s.payment_status === "paid", subscription: s.subscription, customer: s.customer };
  }
  if (base.data.type === "customer.subscription.updated" || base.data.type === "customer.subscription.deleted") {
    const e = subscriptionChanged.safeParse(body);
    if (!e.success) return null;
    const s = e.data.data.object;
    return { kind: "subscription", eventId: e.data.id, created: e.data.created, type: e.data.type, subscription: s.id, status: s.status, customer: s.customer, price: s.items.data[0]?.price.id ?? null };
  }
  return { kind: "ignored", eventId: base.data.id, type: base.data.type };
}
