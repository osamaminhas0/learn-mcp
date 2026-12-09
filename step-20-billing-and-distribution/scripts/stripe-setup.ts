// npm run stripe:setup [-- --staging | --production | --both]
//
// Sets up Stripe TEST mode for this server, idempotently (safe to run again):
//   1. the Pro and Team products and monthly prices (found again by lookup key);
//   2. a customer-portal configuration, where a paying company changes or cancels;
//   3. a webhook endpoint per deployed environment, sending only the three events
//      the server acts on, and its signing secret straight into `wrangler secret put`;
//   4. the Stripe secret key into `wrangler secret put` for the same environment(s);
//   5. the price and portal IDs (not secrets) into wrangler.jsonc.
//
// Reads STRIPE_SECRET_KEY from the git-ignored .env and refuses anything but an
// sk_test_ key. Prints no secret. Needs the Cloudflare account loaded first:
//   set -a; . ../.env.account3; set +a
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readEnvFile } from "./migrations.ts";

const key = readEnvFile("STRIPE_SECRET_KEY") ?? process.env.STRIPE_SECRET_KEY;
if (!key) throw new Error("Put STRIPE_SECRET_KEY=sk_test_... (Stripe Dashboard, Test mode, Developers, API keys) in .env first.");
if (!key.startsWith("sk_test_")) throw new Error("Refusing: this bootcamp server only uses a Stripe TEST key (sk_test_...).");

const ENVIRONMENTS = {
  production: { url: "https://learn-mcp-step-20.osama-minhas-3.workers.dev", wranglerEnv: [] as string[] },
  staging: { url: "https://learn-mcp-step-20-staging.osama-minhas-3.workers.dev", wranglerEnv: ["--env", "staging"] },
};
const targets: (keyof typeof ENVIRONMENTS)[] = process.argv.includes("--production")
  ? ["production"]
  : process.argv.includes("--staging")
    ? ["staging"]
    : ["staging", "production"];

const EVENTS = ["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"];

async function stripe<T>(method: "GET" | "POST" | "DELETE", path: string, form: Record<string, string> | [string, string][] = {}): Promise<T> {
  const body = new URLSearchParams(form as Record<string, string>).toString();
  const url = `https://api.stripe.com/v1${path}${method === "GET" && body ? `?${body}` : ""}`;
  const response = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded" },
    ...(method === "POST" ? { body } : {}),
  });
  const json = (await response.json()) as T & { error?: { message?: string } };
  if (!response.ok) throw new Error(`Stripe ${method} ${path}: ${response.status} ${json.error?.message ?? ""}`);
  return json;
}

const PLANS = [
  { id: "pro", name: "Stockroom Pro", cents: 1900, lookup: "stockroom_step20_pro_monthly", units: 3000 },
  { id: "team", name: "Stockroom Team", cents: 7900, lookup: "stockroom_step20_team_monthly", units: 15000 },
] as const;

// 1. Products and prices.
const prices: Record<string, { price: string; product: string }> = {};
for (const plan of PLANS) {
  const found = await stripe<{ data: { id: string; product: string }[] }>("GET", "/prices", [["lookup_keys[]", plan.lookup], ["active", "true"]]);
  if (found.data[0]) {
    prices[plan.id] = { price: found.data[0].id, product: found.data[0].product };
    console.log(`${plan.name}: price exists (${found.data[0].id})`);
    continue;
  }
  const product = await stripe<{ id: string }>("POST", "/products", {
    name: plan.name,
    description: `Stockroom sales assistant, ${plan.units.toLocaleString("en-US")} usage units a month (bootcamp, test mode).`,
  });
  const price = await stripe<{ id: string }>("POST", "/prices", {
    product: product.id,
    currency: "usd",
    unit_amount: String(plan.cents),
    "recurring[interval]": "month",
    lookup_key: plan.lookup,
  });
  prices[plan.id] = { price: price.id, product: product.id };
  console.log(`${plan.name}: created ${price.id}`);
}

// 2. The customer portal: switch between Pro and Team, cancel, see invoices.
const portalForm: Record<string, string> = {
  "business_profile[headline]": "Stockroom sales assistant: change or cancel your plan",
  "features[invoice_history][enabled]": "true",
  // Stripe requires this whenever subscription updates are on.
  "features[payment_method_update][enabled]": "true",
  "features[subscription_cancel][enabled]": "true",
  "features[subscription_cancel][mode]": "immediately",
  "features[subscription_update][enabled]": "true",
  "features[subscription_update][default_allowed_updates][0]": "price",
  "features[subscription_update][proration_behavior]": "create_prorations",
  "metadata[made_by]": "stockroom-step20-setup",
};
PLANS.forEach((plan, i) => {
  portalForm[`features[subscription_update][products][${i}][product]`] = prices[plan.id].product;
  portalForm[`features[subscription_update][products][${i}][prices][0]`] = prices[plan.id].price;
});
const configs = await stripe<{ data: { id: string; metadata: Record<string, string>; active: boolean }[] }>("GET", "/billing_portal/configurations", { limit: "100" });
const existing = configs.data.find((c) => c.active && c.metadata.made_by === "stockroom-step20-setup");
const portal = existing
  ? await stripe<{ id: string }>("POST", `/billing_portal/configurations/${existing.id}`, portalForm)
  : await stripe<{ id: string }>("POST", "/billing_portal/configurations", portalForm);
console.log(`Customer portal configuration: ${portal.id}`);

// 3 and 4. Per environment: the webhook endpoint and both secrets.
function putSecret(name: string, value: string, wranglerEnv: string[]) {
  const result = spawnSync("npx", ["wrangler", "secret", "put", name, ...wranglerEnv], { input: value, stdio: ["pipe", "inherit", "inherit"], shell: true });
  if (result.status !== 0) throw new Error(`wrangler secret put ${name} failed`);
}

const endpoints = await stripe<{ data: { id: string; url: string }[] }>("GET", "/webhook_endpoints", { limit: "100" });
for (const target of targets) {
  const { url, wranglerEnv } = ENVIRONMENTS[target];
  const hook = `${url}/billing/stripe-webhook`;
  // Stripe shows a signing secret only when the endpoint is created, so an
  // existing endpoint for this URL (made by an earlier run) is replaced.
  for (const old of endpoints.data.filter((e) => e.url === hook)) {
    await stripe("DELETE", `/webhook_endpoints/${old.id}`);
    console.log(`${target}: replaced the old webhook endpoint ${old.id}`);
  }
  const form: [string, string][] = [["url", hook], ["description", `Stockroom step 20 (${target})`]];
  EVENTS.forEach((e) => form.push(["enabled_events[]", e]));
  const endpoint = await stripe<{ id: string; secret: string }>("POST", "/webhook_endpoints", form);
  console.log(`${target}: webhook endpoint ${endpoint.id} -> ${hook}`);
  putSecret("STRIPE_WEBHOOK_SECRET", endpoint.secret, wranglerEnv);
  putSecret("STRIPE_SECRET_KEY", key, wranglerEnv);
}

// 5. The IDs into wrangler.jsonc (both environments share the one test account).
const config = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url).href);
let text = readFileSync(config, "utf8");
text = text
  .replace(/"STRIPE_PRICE_PRO": "[^"]*"/g, `"STRIPE_PRICE_PRO": "${prices.pro.price}"`)
  .replace(/"STRIPE_PRICE_TEAM": "[^"]*"/g, `"STRIPE_PRICE_TEAM": "${prices.team.price}"`)
  .replace(/"STRIPE_PORTAL_CONFIG": "[^"]*"/g, `"STRIPE_PORTAL_CONFIG": "${portal.id}"`);
writeFileSync(config, text);
console.log("wrangler.jsonc now has the price and portal IDs. Redeploy for them to take effect.");
