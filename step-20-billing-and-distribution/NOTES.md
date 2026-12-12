# Step 20 notes: billing and distribution

**Live MCP URL:** https://learn-mcp-step-20.osama-minhas-3.workers.dev/mcp

**Staging:** `https://learn-mcp-step-20-staging.osama-minhas-3.workers.dev/mcp`

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png), [chatgpt-4.png](screenshots/chatgpt-4.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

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
- Release 1.3.1 (2026-12-12): the eval gate passed 33 of 33 on staging through Claude Code,
  then production (`X-Stockroom-Release: 1.3.1`); see [RELEASE.md](RELEASE.md).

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
2026-12-10: `<claude-user-email>` and `<chatgpt-user-email>`), then seeded the
same day:

| Client | User | Company | Tier | Data |
| --- | --- | --- | --- | --- |
| Claude | `<claude-user-email>` | Osama Minhas's company | shared (`HYPERDRIVE`) | 141 orders, 3 policy documents, 12 products embedded |
| ChatGPT | `<chatgpt-user-email>` | Arman Businesses's company | dedicated (`HYPERDRIVE_ENTERPRISE`) | the same sample set, in its own database |

Both companies start on the Free plan (150 units a month), each with its own counter.

Run in `step-20-billing-and-distribution` with `../.env.account3` loaded:

1. `npm run db:seed -- <claude-user-email> --production`
2. `npm run db:make-dedicated -- <chatgpt-user-email> "Arman Businesses's company" --production`
3. `npm run embed -- --production`

## Results

Against **production** on 2026-12-10, each client as its own user and company, checked
against the database (billing rows in the shared database, where all billing lives; audit
rows in each company's own database; times UTC).

| Client | Screenshot | What it shows | Database |
| --- | --- | --- | --- |
| ChatGPT | `chatgpt.png` | A 12-month report's status check refused: "Usage limit reached: get_report_status needs 1 unit(s), and 150 of 150 units of your company's Free plan … Nothing was done", with the reset date (2027-01-01), the `upgrade_plan` advice and the `/pricing` link | Two `over_limit` audit rows for `get_report_status` at 07:21:30 and 07:21:33 in the dedicated database, after six reports that day |
| ChatGPT | `chatgpt-2.png` | The model's summary: 150/150 used, resets 1 January 2027 | as above |
| ChatGPT | `chatgpt-3.png`, `chatgpt-4.png` | After the test-mode Checkout: `get_my_plan` widget on **Pro**, 150 used, 2,850 left of 3,000, $19, reset 2027-01-01 | Checkout session recorded 07:22:14; `checkout.session.completed` applied once; plan change to `pro`, active, with a real test subscription, event time 07:22:58 |
| Claude | `claude-2.png` | After the test-mode Checkout: `get_my_plan` widget on **Pro**, 93 used, 2,907 left of 3,000, reset 2027-01-01 | Two Checkout sessions recorded (07:03, 07:04; the first was left unpaid), one `checkout.session.completed` applied, plan change to `pro`, active, event time 07:05:48 |
| Claude | `claude.png` | After the Pro subscription was cancelled in the Stripe portal: a 2023 to 2025 report refused, "148 of the 150 units on your Free plan are used … all three requests were turned down and nothing ran", reset 2027-01-01, with the upgrade, wait and lighter-query options | `customer.subscription.deleted` applied at 07:31:32 (plan change to `free`, `canceled`, same subscription); two reports run after it; three `over_limit` audit rows for `generate_sales_report` at 07:37:37, 07:39:23 and 07:39:29 |

**Tenant isolation:** each company's units were counted separately: ChatGPT's company used
its 150 and was refused, while Claude's company, the same day, had used 93. Each company's
Checkout, webhook event and plan change carry only its own `org_id`, and ChatGPT's upgrade
did not change Claude's company or the other way round.

**Order in Claude:** the upgrade (`claude-2.png`) came first. On the first try Claude would
not repeat an identical report, so the company never reached its limit. The Pro
subscription was then cancelled in the Stripe portal (opened by `upgrade_plan` for a paying
company). The webhook moved the company back to Free, which kept its 93 units used, and
two more reports reached the limit (`claude.png`). This also checks the cancellation path:
the plan follows Stripe's newest event, and that company's usage counter is not reset.

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 417 tests in the Workers runtime, including the cross-tenant suite
npm run check:architecture                      # the ARCHITECTURE.md rules (CI runs it too)
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3
npm run evals                                   # the tool-choice eval set through the Claude API (needs an API key)
npm run evals -- --runner=claude-code          # the same eval through Claude Code on a Claude plan (claude auth login once); no tool runs
npm run preview                                 # the widgets in a local MCP Apps host, no server needed

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-20-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8803/mcp (widgets and skills are rebuilt first)

set -a; . ../.env.account3; set +a              # this fork's Cloudflare account 3 (token never committed)
npm run db:migrate:all -- --production         # Neon migrations on every tenant database, as the owner role (--staging for staging)
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run db:seed-event-target -- <email> --production# makes the step 15 threshold event easy to trigger
npm run db:seed-injection -- <email> --production# plants one prompt-injection attempt to test against
npm run stripe:setup -- --both                  # Stripe TEST mode products, prices and webhook (idempotent)
npm run db:d1:staging && npm run deploy:staging # learn-mcp-step-20-staging
npm run check:staging                           # live cross-tenant check against staging
npm run release:gate                            # the eval gate before production
npm run db:d1:production && npm run deploy:production  # learn-mcp-step-20
```

This fork keeps no Neon dev branches from step 10 on (Neon's free plan allows 10 branches), so local work runs against the Docker test database through `npm test`; `npm run dev` needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env` pointed at a branch you can write to.

## Neon compute hours fix (2026-12-12)

A check of every live step before tagging asked Neon how long each database had been awake (`pg_postmaster_start_time()`). The databases behind steps 14 to 20 had been up for 18 to 70 hours without a break; those of the other steps were asleep until the check woke them.

- **Why.** The event relay ran every minute and reads Neon for every company. A Neon database goes to sleep after five idle minutes, so it never did.
- **Why it matters.** Neon's free plan gives each project [100 compute hours a month](https://neon.com/docs/introduction/plans) and suspends the project's databases when they run out. One database awake all day at the smallest size uses 6 of them. Steps 17 to 20 share a project with four such databases, so it would have stopped after about four days.
- **The fix.** The relay runs every six hours (`triggers` in `wrangler.jsonc`), and not at all on staging. Only the schedule changed, not the code. Orders and reports still announce their events at once through the queue; the relay only re-sends an event whose queue message was lost, which can now take up to six hours instead of a minute. On a paid plan it should go back to every minute.
- **Live:** set on 2026-12-12 (19:05 UTC) with `wrangler triggers deploy`, which changes the schedule without a new Worker version, and read back from Cloudflare. Twelve minutes later this step's databases had gone to sleep, for the first time since they were in use.

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Step 20 was copied from step 19, so it had the same bugs; the fixes and their regression tests were brought across. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Scopes on protocol methods (A).** `tasks/get` needs `stockroom:read`; `tasks/update` and `tasks/cancel` need `stockroom:write` and are rate-limited and audited; the company's skills need `stockroom:read`.
- **Import batches can't be lost (B).** Producer and consumer share one limit (500 characters per field, 20 columns); a bad row fails alone; an unreadable batch marks its rows failed.
- **Authority at run time (C).** Membership is re-checked before each imported row and each webhook send. Step 20's plan check stays once per message: a downgrade since the import started refuses the rest, as before.
- **`submit_draft` can't create two orders (D).** The order reference is fixed before the commit, so a retry after a crash returns the same order.
- **Cancellation is the database's decision (E).** Save and cancel share an advisory lock. Step 20's plan checks before reading and before saving still run first; if the save is refused because the report was cancelled, the run ends as cancelled.
- **Customers are grouped by ID (F, F2).** Reports, `answer_business_question` and `get_sales_summary` keep two customers with the same name apart.

After the fixes: typecheck passes, the architecture check passes, and **417 tests pass** (391 before). Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## Practice
1 D, 2 B, 3 A, 4 C, 5 B, 6 A, 7 C, 8 D, 9 D, 10 A
## Reflection

- What I learned: I learned that billing needs verified plan changes and company-scoped usage checks, including what happens after a subscription is cancelled.
- What was hard and how I got past it: Claude would not repeatedly run the same report to reach the limit. Cancelling the test subscription through the Stripe portal returned the company to Free without resetting usage, which let me check the downgrade and over-limit behavior.
- What I will learn next on my own: I want to reproduce duplicate and out-of-order webhook tests myself and verify that usage stays with the right company through plan changes.

