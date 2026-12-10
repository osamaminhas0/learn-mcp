https://learn-mcp-step-20.osama-minhas-3.workers.dev/mcp

# Step 20 notes: billing and distribution

Staging: `https://learn-mcp-step-20-staging.osama-minhas-3.workers.dev/mcp`

## What I built

- **Three plans** (Free 150, Pro 3,000 for $19, Team 15,000 for $79 usage units a
  month), priced from the cost per call ([BILLING.md](BILLING.md)).
- **A usage check on every tool call**, in the one tool wrapper, counted per company in
  the `CompanyUsage` Durable Object (`org:<orgId>`). Atomic, so concurrent calls can't
  pass the limit; failed calls are refunded; at the limit a clear message with the
  reset date, what to do and the `/pricing` link; `over_limit` in the audit log.
- **A cost confirmation** for calls that use at least 5% of the month (a year-long
  report on Free): form-mode elicitation with step 16's sealed `requestState`, or the
  two-call `confirmation_token` fallback.
- **`get_my_plan`** with the `plan-usage` widget (plan, usage bar, reset date; admins get
  Upgrade buttons that open Stripe with `app.openLink`, no checkout in the widget).
- **`upgrade_plan`** (admins only): a Stripe Checkout session recorded against the
  company first, opened by URL-mode elicitation or returned as a link; a paying company
  gets the billing portal.
- **The Stripe webhook** at `/billing/stripe-webhook`: signature first, company found
  from our own record through a narrow RLS lookup (never metadata), each event once,
  older events ignored.
- **Run-time plan checks** in imports and reports: work started on a paid plan stops if
  the subscription was cancelled meanwhile.
- **Distribution:** [DISTRIBUTION.md](DISTRIBUTION.md) (Claude and ChatGPT checklists,
  listing text, reviewer account, test cases, what's missing), `/privacy`, `/terms`,
  `/pricing`, and `LISTING_MODE=chatgpt-listing` for OpenAI's rule 5.1. Every tool now
  carries `annotations.title`; widgets moved to `ui://stockroom/v3/`.
- `npm run stripe:setup`: products, prices, portal configuration, a webhook endpoint per
  environment and the Stripe secrets, idempotently.

## Tests

- 391 tests pass (`npm test`), up from 369 in step 19. New: `test/billing.test.ts` (16),
  the directory-readiness test, the billing rows of the data matrix.
- Typecheck and the architecture check (rules R1 to R7; R4 now covers the Stripe
  secrets, read only in `src/stripe.ts`) pass.
- `npm run check:staging` against the deployed staging Worker: all PASS (2026-12-10).

## Resources (Cloudflare account 3, subdomain `osama-minhas-3`)

- Workers `learn-mcp-step-20` and `learn-mcp-step-20-staging`.
- D1 `learn-mcp-step-20-auth`, `learn-mcp-step-20-staging-auth`; KV for tenant placement
  per environment; 8 queues; the Workflow; four Hyperdrive configs (caching off).
- Neon: branch `step-20` and `step-20-staging` in both projects (from step 18's
  branches), migrations up to 0015 applied to all four.
- Stripe (test mode, a bootcamp-only account): products Stockroom Pro and Team with
  monthly prices `price_1UkrIA8EgiqyMOdyuA5c5riF` (Pro) and
  `price_1UkrIB8EgiqyMOdyZ7ejJl7M` (Team), portal configuration
  `bpc_1UkrIN8EgiqyMOdyZ05FyUOh`, and one webhook endpoint per environment (three
  events). Keys and webhook secrets are Wrangler secrets only. Checked 2026-12-10: a
  Checkout session for the Pro price is created, and an unsigned webhook gets 400.

## Seeded data

Both users signed up on **production** (checked in D1 `learn-mcp-step-20-auth` on
2026-12-10: `osama.minhas333@gmail.com` and `armanbusinesses9@gmail.com`), then seeded the
same day:

| Client | User | Company | Tier | Data |
| --- | --- | --- | --- | --- |
| Claude | `osama.minhas333@gmail.com` | Osama Minhas's company | shared (`HYPERDRIVE`) | 141 orders, 3 policy documents, 12 products embedded |
| ChatGPT | `armanbusinesses9@gmail.com` | Arman Businesses's company | dedicated (`HYPERDRIVE_ENTERPRISE`) | the same sample set, in its own database |

Both companies start on the Free plan (150 units a month), each with its own counter.

Run in `step-20-billing-and-distribution` with `../.env.account3` loaded:

1. `npm run db:seed -- osama.minhas333@gmail.com --production`
2. `npm run db:make-dedicated -- armanbusinesses9@gmail.com "Arman Businesses's company" --production`
3. `npm run embed -- --production`

## Results

To be filled in after the screenshots, checked against the database.

## Practice

## Reflection
