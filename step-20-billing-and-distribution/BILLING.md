# Billing: plans, usage limits and Stripe (step 20)

Stockroom's sales assistant charges each **company** (tenant) for a monthly plan. This
file explains how the plans were priced, how usage is counted and checked, and how a
payment changes a plan. Stripe runs in **test mode only**: the server refuses any key
that isn't `sk_test_...` and any webhook event with `livemode: true`.

## The plans

| Plan | Units a month | Price | Cost to us at the limit (estimate) | Who it's for |
| --- | ---: | ---: | ---: | --- |
| Free | 150 | $0 | about $0.05 | Trying it out: a few questions a day |
| Pro | 3,000 | $19 / month | about $1.00 | One sales team using it every day |
| Team | 15,000 | $79 / month | about $5.00 | Several teams, reports and imports |

Plans live in code (`src/plans.ts`, one source for the server, the widget and the
pricing page) and each company's current plan lives in Neon (`billing_plan_changes`,
the newest row wins; no row means Free).

### How the limits were set: from cost per call

The limits start from what a call costs to run (book lesson 17.9), not from a count of
tools. A **unit** is roughly one ordinary call. The weights reflect what each call
spends:

| Call | Units | Why |
| --- | ---: | --- |
| Most calls (lists, settings, drafts, one order) | 1 | One Worker request and one short Neon transaction through Hyperdrive |
| `search_sales_policy`, `find_products`, `add_policy_document` | 2 | Adds a Workers AI `bge-m3` embedding |
| `show_sales_dashboard` | 2 | Up to six panels, several queries in one transaction |
| `generate_sales_report`, `start_sales_report` | 1 per month covered (12 for a year, at most 36) | A Workflow run that reads every order of each month |
| `bulk_import_orders` | 1 + 1 per 25 rows | Queue messages and one transaction per batch of rows |
| `get_my_plan`, `upgrade_plan` | 0 | A company at its limit must still see why and be able to upgrade |

Cost per unit, on Cloudflare's and Neon's paid list prices (December 2026), is well
under $0.001 for an ordinary call: about $0.0000003 per Worker request, Durable Object
and Hyperdrive calls in the same range, a Neon compute share of a few milliseconds, and
$0.000012 or so per embedding. Using a generous **$0.0003 per unit** to cover Workflow
steps, storage and logs, Pro at its limit costs us about $1 against $19 of revenue and
Team about $5 against $79, which leaves room for Stripe's fees (2.9% + 30¢) and support.
Free is capped low (150 units) because it earns nothing.

## Usage: counted per company, checked on every call

- **Where:** one `CompanyUsage` Durable Object per company, named `org:<orgId>` with
  the tenant helper (`src/user-state.ts`, `companyUsageFor`). One company's calls can
  never count against another's: they reach different objects.
- **When:** in the single tool wrapper in `src/server.ts`, right after the rate limit and
  before the tool runs, for every tool except the two unmetered ones. A new tool is
  metered without anyone remembering to.
- **Atomic:** a Durable Object handles one request at a time, so "check the limit, then
  add the units" can't interleave. Twenty calls at once with ten units left: exactly ten
  run (`test/billing.test.ts`).
- **The month** is the calendar month in UTC. The counter starts again on the 1st.
- **Refunds:** a call that throws or returns an error gives its units back, so a typo
  doesn't cost the company.
- **At the limit:** the call does nothing and returns a recoverable error that states
  the units needed, the units used, the reset date, what to do next (an admin: run
  `upgrade_plan`; a member: ask an admin) and a link to the public `/pricing` page. The
  audit log records the call with the outcome `over_limit`.

### Confirming a large cost first

A call that would use at least 5% of the month's units (and at least 5 units) asks
first. On Free that is 8 units, so a year-long report (12 units) asks; on Pro it is 150,
on Team 750. The question states the cost: *"This generate sales report uses 12 of your
company's 150 monthly usage units (8% of the Free plan); 150 are left this month."*

- With form-mode elicitation, the server answers `input_required` with a form (type the
  word `USE`), and its `requestState` is sealed with step 16's codec: bound to the
  company, the user, the tool, a hash of the arguments and a five-minute expiry.
- Without elicitation, the first call returns the question and a `confirmation_token`
  (the same sealed value); the second call with that token runs. Asking uses no units.

## Upgrading: payment never passes through the chat

1. An **admin** (owner or admin role, re-checked from the database on every request)
   calls `upgrade_plan` with `pro` or `team`. A member is refused before Stripe is called.
2. The server creates a Stripe Checkout session (subscription mode, 30-minute expiry)
   and records its ID against the company in `billing_checkouts` **before** returning
   the link. Nothing about the company is sent to Stripe: no metadata, no org ID.
3. A client with URL-mode elicitation gets `input_required` with the Checkout URL and
   opens it itself; any other client gets the link to show the user. The widget's
   Upgrade button uses `app.openLink`. There is no checkout and no card field in the
   chat or the widget.
4. A company that already pays gets Stripe's **customer portal** instead (change between
   Pro and Team, or cancel), never a second subscription.
5. The plan changes only when Stripe's webhook says so.

## The webhook

`POST /billing/stripe-webhook` (`src/billing-http.ts`, `src/billing.ts`):

1. **Signature first**, over the raw body: `Stripe-Signature` must carry a `v1` HMAC that
   matches the endpoint's signing secret, within 5 minutes. Otherwise 400, nothing read.
2. **Parse only what we use** (Zod). `livemode: true` is refused. Other event types are
   acknowledged and ignored.
3. **Find the company from our own record.** A Checkout event's session ID, or a
   subscription event's subscription ID (recorded when that session was paid), is looked
   up through one narrow function in `src/db.ts` (`companyForStripeRef`). The tables
   are under forced row-level security, and the webhook has no signed-in user, so that
   lookup sets `app.stripe_ref` (not a tenant) in a read-only transaction, and a
   SELECT-only policy shows just the row with that Stripe ID. It returns a company only
   when exactly one row matches. Metadata in the event is never read.
4. **As that company** (the step 6 tenant helper), record the event ID in
   `billing_events`. Its primary key makes the event count once, even when two deliveries
   race. A duplicate changes nothing.
5. **Order by Stripe's time:** an event older (by `event.created`) than the newest plan
   change already applied is recorded as `stale` and ignored.
6. Insert the new plan change, then refresh the company's usage object from Neon.

Answers: 400 bad signature or body (Stripe stops), 500 database error (Stripe retries),
200 otherwise. Events for a company this deployment doesn't know answer 200 with
`unknown_company`: production and staging share one Stripe test account, so each
receives the other's events.

| Stripe event | Effect |
| --- | --- |
| `checkout.session.completed`, paid | The plan recorded with that session |
| `customer.subscription.updated`, active / trialing / past_due | The plan whose Stripe price is on the subscription |
| `customer.subscription.updated`, canceled / unpaid / paused | Free |
| `customer.subscription.deleted` | Free |

## Background work re-checks the plan

An import or a report records the plan it started on. Right before each consequential
step (each import batch, and a report's reading and saving steps), it reads the
company's plan from Neon again. If the subscription was cancelled or downgraded since,
the work stops with a clear reason and does nothing more: import rows are marked
`refused`, a report is `cancelled`. Same pattern as the step 12 to 16 membership
re-checks.

## Setup and secrets

| Value | Where | How |
| --- | --- | --- |
| `STRIPE_SECRET_KEY` (sk_test_...) | Wrangler secret, both environments; `.env` locally (git-ignored) | `npm run stripe:setup` puts it |
| `STRIPE_WEBHOOK_SECRET` (whsec_...) | Wrangler secret, one per environment | `npm run stripe:setup` creates the endpoint and puts its secret |
| `STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM`, `STRIPE_PORTAL_CONFIG` | `wrangler.jsonc` vars (not secrets) | written by `npm run stripe:setup` |
| `LISTING_MODE` | `wrangler.jsonc` var | `default`, or `chatgpt-listing` (see DISTRIBUTION.md) |

Only `src/stripe.ts` reads the two Stripe secrets (architecture rule R4,
`scripts/check-architecture.sh`).

## Tests

`test/billing.test.ts` (16 tests) covers: Free's limits and `get_my_plan`; a member's
upgrade refused before Stripe is called; the Checkout link recorded against the company
first and nothing sent to Stripe about the company; URL-mode `input_required`; bad,
missing, old and live-mode signatures refused; a session recorded for company A that
can't change company B even when its metadata names B; a duplicate event applied once,
even when both deliveries race; an older event that doesn't undo a newer one; the
portal for a paying company; twenty concurrent calls that can't pass the limit; the
over-limit message and pricing link; one company's usage not counting against another's;
the cost confirmation and the refund; and an import and a report started on Pro that stop
after a cancellation. `test/data-matrix.test.ts` adds the billing tables and both new
tools to the cross-tenant matrix.
