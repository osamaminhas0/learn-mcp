# Step 19 notes: the intent-driven sales dashboard

**Live MCP URL:** https://learn-mcp-step-19.osama-minhas-2.workers.dev/mcp

**Staging:** `https://learn-mcp-step-19-staging.osama-minhas-2.workers.dev/mcp`

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png), [claude-3.png](screenshots/claude-3.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png), [chatgpt-4.png](screenshots/chatgpt-4.png), [chatgpt-5.png](screenshots/chatgpt-5.png), [chatgpt-6.png](screenshots/chatgpt-6.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

- **`show_sales_dashboard`**, a read-only tool that composes a dashboard for the request
  rather than showing one fixed screen ([DASHBOARD.md](DASHBOARD.md), `src/dashboard.ts`).
  The model picks:
  - a **period**: this month, last month, this or last quarter, year to date, last year,
    the last 12 months, all time, or a custom `from`/`to`
  - up to **six panels** from ten: KPI cards, revenue trend, top products, top customers,
    sales by city, recent orders, the monthly target, my draft order, bulk imports and
    sales reports
  - a **title**, and whether to **compare** with the period before
  - Every panel is read in one read-only tenant transaction. The draft comes from the
    caller's own Durable Object.
- **A composable widget library** (`widgets/shared/ui.tsx`, `styles.css`): Card, KPI card
  with count-up and sparkline, ranked bar list, area trend chart with a dashed previous
  period and a hover tooltip, target ring, progress bar, sortable data table, segmented
  control, skeletons and empty states.
  - All of it is plain React, SVG and CSS. A chart library or web font would be blocked
    by the host's sandbox, and would make the page bigger.
  - It follows the host's light or dark theme and safe-area insets, and respects reduced
    motion.
- **The sales-dashboard widget** (`ui://stockroom/v2/sales-dashboard.html`). It is fully
  interactive without a new chat message:
  - change the period, the comparison or the panels
  - click a product, customer or city to see its orders under that row (through
    `list_orders`, with Load more)
  - open a report's detail
  - refresh, download the visible numbers as a CSV, or go full screen
  - Bulk imports refresh themselves while they run.
  - Each change also updates the model's context, so "what stands out here?" is answered
    about what is on screen. "✨ Ask for insights" sends that as a message.
- **The other four widgets were restyled on the same library:**
  - the orders table: sortable, large orders flagged, CSV download
  - the sales chart: a trend for months, ranked bars with shares for products and
    customers, and a switch between the three that calls `get_sales_summary` itself
  - the report status: progress, then the finished report as a trend and bars
  - the order form
- **The monthly-sales-review skill** (1.1.0) builds its numbers with one dashboard call
  instead of three summary calls.
- **A dashboard eval of 20 requests** (`evals/dashboard-cases.json`,
  `npm run evals -- --set dashboard`). Each case names the tool, the arguments and the
  panels it must include, and the widget.
  - Four cases (D17 to D20) should **not** produce a dashboard. They check that
    generative UI isn't used where a focused widget or a plain answer is better.
  - `test/evals-contract.test.ts` checks every tool, argument, enum value, panel and
    widget in the set against the real server in CI.
  - The automated run needs Claude API credits, as in step 17; the manual pass in
    Claude and ChatGPT below stands in for it.
- **A local widget preview** (`npm run preview`, `preview/`), for looking at the widgets
  in a browser while building them:
  - a stand-in host built on the SDK's `AppBridge`, serving sample data only
  - query options `?widget=`, `&theme=light|dark` and `&panels=`
- Release **1.2.0** ([CHANGELOG.md](CHANGELOG.md)).

## Tests

- 369 tests pass (`npm test`), up from step 18's count. New: `test/dashboard.test.ts`
  (periods, every panel against the fixture, custom ranges, the draft, input checks and
  another company seeing none of it), a `show_sales_dashboard` row in the data matrix,
  the dashboard eval contract, and the widget resource for the new page.
- `npm run check:architecture` passes (R1 to R7).
- `npm run check:staging` passes on the deployed staging Worker (2026-12-09).
- Both Workers answer 401 without a token.
- Release 1.2.1 (2026-12-12): the eval gate passed 31 of 31 on staging through Claude Code,
  then production (`X-Stockroom-Release: 1.2.1`); see [RELEASE.md](RELEASE.md).

## Resources

| | Production | Staging |
| --- | --- | --- |
| Worker | `learn-mcp-step-19` | `learn-mcp-step-19-staging` |
| D1 | `learn-mcp-step-19-auth` | `learn-mcp-step-19-staging-auth` |
| KV | step 19's own | step 19's own |
| Queues, Workflow | `learn-mcp-step-19[-staging]-...` | |
| Neon branches, Hyperdrive | **shared with step 18** (`step-18`, `step-18-staging`; step 18's four configs) | |

- **Sharing (my choice):** Neon's branch limit and Cloudflare's 10 Hyperdrive configs
  are full, and step 19 adds no Neon migration, so it reads step 18's branches.
- **Cron:** account 2's free plan allows 5 cron triggers, and all 5 were in use. On my
  choice, the slot of step 18's **staging** Worker went to step 19 production. Staging
  Workers of steps 18 and 19 now have no cron. Their events are still sent at once; only
  the re-send of a lost event does not run there.

## Users and data

Both signed up on **production** on 2026-12-09 (checked in D1 `learn-mcp-step-19-auth`:
two users, one company each), then seeded on 2026-12-10:

| Client | User | Company | Tier | Data |
| --- | --- | --- | --- | --- |
| Claude | `<claude-user-email>` | Osama Minhas's company | shared (`HYPERDRIVE`) | 141 orders (2026-01-01 to 2026-12-28, so a few sample orders are dated later this month; 5 orders up to 2026-12-09), 3 policy documents, 12 products embedded |
| ChatGPT | `<chatgpt-user-email>` | Arman Businesses's company | dedicated (`HYPERDRIVE_ENTERPRISE`) | the same sample set, in its own database |

Neither company has a playbook yet, so the target panel says no target is set until an
admin sets one (`update_company_playbook`).

Run in `step-19-generative-ui-dashboard` with `../.env.account2` loaded:

1. `npm run db:seed -- <claude-user-email> --production`
2. `npm run db:make-dedicated -- <chatgpt-user-email> "Arman Businesses's company" --production`
3. `npm run embed -- --production`

## Retrospective: where generative UI helps, and where a fixed UI is better

**It helps when the question decides the screen.** "Are we on track for the target?" and
"show me last quarter's best customers" need different numbers. One tool that composes
the panels answers both, so the user doesn't navigate a fixed dashboard looking for the
part that matters. Because the panels are named data (not model-written HTML), the
answer is still exact, testable and the same for every client.

**It helps when the follow-up is visual.** Changing the period or drilling into a
customer happens in the widget, without another model turn, so it is fast, costs no
tokens and can't be misread. The model still learns what is on screen through
`updateModelContext`.

**A fixed UI is better for repeated, exact tasks.** Entering an order (the order form), a
long list to scroll (the orders table) and a report's progress (the report widget) are
the same every time. A composed layout would only add variety where people want
muscle memory. The eval keeps these on their own widgets (D17 to D19).

**A fixed UI is better when nothing needs showing.** A policy answer (D20) is text with a
citation; a dashboard would hide it.

**The costs.**
- The model can pick a poor set of panels. The tool limits it to six from ten, and the
  descriptions say which panel answers which question.
- A large page: each widget is about 470 KB, under the 600 KB test cap. React is most
  of it.
- Every panel is another query to keep tenant-safe, so the dashboard has its own row in
  the data matrix.

## Results

Two different intents produced two different dashboards, one in each client, each as its
own user. Every number on screen was checked against the production database, and each
call against the audit log, on 2026-12-10.

### Claude (claude.ai, user 1, shared tier), 2026-12-09

`claude.png`, `claude-2.png`, `claude-3.png`

- **Ask:** "Show me how last quarter went: totals, the trend, and our best products and
  customers. Use the Stockroom sales dashboard."
- **Tool:** `step 19 · show_sales_dashboard`, period `last_quarter`, titled "Last quarter
  sales review".
- **Dashboard:** Q3 2026 compared with April to June 2026.
  - KPI cards: revenue PKR 1.16M (+11.8%), 36 orders (+5.9%), 576 units (+20.0%),
    average order PKR 32K (+5.6%)
  - a monthly trend with the previous quarter dashed
  - top 8 products (Black Tea 950g first, PKR 180K) and top 8 customers (Sialkot
    Supplies first, PKR 258K, 22%)
  - the "Your company only" footer
- **Checked in the database:**
  - Q3: 36 orders, 576 units, PKR 1,164,410
  - Q2: 34 orders, 480 units, PKR 1,041,720
  - So +11.8%, +5.9% and +20.0% are right.
  - Audit log of user 1's company (shared project): one `show_sales_dashboard` call,
    `ok`, 1,415 ms, at 19:04:01 UTC.
- Claude's summary used only the tool's numbers (revenue up 12%, orders up 6%, Sialkot
  Supplies about a fifth of revenue).

### ChatGPT (user 2, dedicated tier), 2026-12-09

`chatgpt.png` to `chatgpt-6.png`

- **Ask:** "Give me a dashboard of this month so far: the latest orders, sales by city,
  and my draft order. Use the Stockroom sales dashboard."
- **Tool:** "Opened Show a sales dashboard", period `this_month`, titled "December so far".
- **Dashboard:** December 2026 up to the 9th, compared with 1 to 9 November.
  - recent orders: 5 orders, PKR 134K
  - sales by city: Islamabad PKR 62K, Quetta PKR 61K, Peshawar PKR 11K
  - my draft order: empty, with "Start a draft"
  - So a **different set of panels** from Claude's dashboard, chosen from the request.
- **Checked in the database:**
  - December 1 to 9: 5 orders, 79 units, PKR 133,850, matching ChatGPT's "PKR 133,850,
    5 orders"
  - Audit log of user 2's company (dedicated project, its own database): one
    `show_sales_dashboard` call, `ok`, 1,355 ms, at 19:05:26 UTC.
- ChatGPT also repeated the numbers in its own text and chart under the widget. They
  match the tool's.

### Tenant isolation

Each company's audit log holds only its own user's one call, in its own database: the
shared project for user 1, the dedicated project for user 2. Neither dashboard shows the
other company's data. Both companies hold the same sample set, so the proof is the
audit log and the tier each call ran on, plus `test/dashboard.test.ts` and the data
matrix row in CI.

### Claude and ChatGPT compared

Both clients rendered the same widget, in its dark theme. Claude showed it with no
extra text beyond a short summary. ChatGPT added its own written copy of the dashboard
under the widget. Neither needed a hint beyond "Use the Stockroom sales dashboard" to
pick `show_sales_dashboard`.

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 395 tests in the Workers runtime, including the cross-tenant suite
npm run check:architecture                      # the ARCHITECTURE.md rules (CI runs it too)
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3
npm run evals                                   # the tool-choice eval set through the Claude API (needs an API key)
npm run evals -- --runner=claude-code          # the same eval through Claude Code on a Claude plan (claude auth login once); no tool runs
npm run preview                                 # the widgets in a local MCP Apps host, no server needed

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-19-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8803/mcp (widgets and skills are rebuilt first)

set -a; . ../.env.account2; set +a              # this fork's Cloudflare account 2 (token never committed)
npm run db:migrate:all -- --production         # Neon migrations on every tenant database, as the owner role (--staging for staging)
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run db:seed-event-target -- <email> --production# makes the step 15 threshold event easy to trigger
npm run db:seed-injection -- <email> --production# plants one prompt-injection attempt to test against
npm run db:d1:staging && npm run deploy:staging # learn-mcp-step-19-staging
npm run check:staging                           # live cross-tenant check against staging
npm run release:gate                            # the eval gate before production
npm run db:d1:production && npm run deploy:production  # learn-mcp-step-19
```

This fork keeps no Neon dev branches from step 10 on (Neon's free plan allows 10 branches), so local work runs against the Docker test database through `npm test`; `npm run dev` needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env` pointed at a branch you can write to.

## Neon compute hours fix (2026-12-12)

A check of every live step before tagging asked Neon how long each database had been awake (`pg_postmaster_start_time()`). The databases behind steps 14 to 20 had been up for 18 to 70 hours without a break; those of the other steps were asleep until the check woke them.

- **Why.** The event relay ran every minute and reads Neon for every company. A Neon database goes to sleep after five idle minutes, so it never did.
- **Why it matters.** Neon's free plan gives each project [100 compute hours a month](https://neon.com/docs/introduction/plans) and suspends the project's databases when they run out. One database awake all day at the smallest size uses 6 of them. Steps 17 to 20 share a project with four such databases, so it would have stopped after about four days.
- **The fix.** The relay runs every six hours (`triggers` in `wrangler.jsonc`). Only the schedule changed, not the code. Orders and reports still announce their events at once through the queue; the relay only re-sends an event whose queue message was lost, which can now take up to six hours instead of a minute. On a paid plan it should go back to every minute.
- **Live:** set on 2026-12-12 (19:05 UTC) with `wrangler triggers deploy`, which changes the schedule without a new Worker version, and read back from Cloudflare. This step's production database (shared by steps 18 and 19) was still awake, because I was using step 18 until five minutes before; its last query was mine, and the relay sent none after it. Every other database had gone to sleep.

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Scopes on protocol methods (A).** `tasks/get` now needs `stockroom:read`; `tasks/update` and `tasks/cancel` need `stockroom:write` and are rate-limited and written to the audit log; listing or reading the company's skills needs `stockroom:read`. Before, these ran with any token. Test: `security.test.ts`, every token kind x every method.
- **Import batches can't be lost (B).** The producer and the queue consumer now share one limit (500 characters per field, 20 columns). A bad row fails alone with a clear reason, and a batch the consumer can't read marks its rows failed instead of being dropped, so an import never stays "running" forever. Tests: `imports.test.ts` (501-character field, 30 columns, unreadable batch).
- **Authority at run time (C).** Membership is re-checked before each imported row and before each webhook send, so a user removed mid-run has the rest refused; a demoted member can still import, since members may create orders. Tests: `imports.test.ts` and `events.test.ts`.
- **`submit_draft` can't create two orders (D).** The order reference is fixed in the draft before the database commit, so a retry after a crash between the commit and the Durable Object cleanup returns the same order. Tests: `user-state.test.ts` (crash after the commit, concurrent retries, a changed draft).
- **Cancellation is the database's decision (E).** Save and cancel take the same advisory lock, so a report is never both cancelled and saved; a cancelled run reads and saves nothing more, and a failed Workflow `terminate()` is logged instead of ignored. Tests: `tasks.test.ts` (4 race cases).
- **Reports total customers by ID (F).** Two customers with the same name stay separate, and a renamed customer is counted once. Tests: `reports.test.ts`.
- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, the architecture check passes, and **395 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## Practice

1 C, 2 D, 3 A, 4 D, 5 C, 6 B, 7 A, 8 B, 9 D, 10 A

## Reflection

- What I learned: I learned how the model can choose dashboard panels around a question while the server supplies the company-scoped numbers and comparisons.
- What was hard and how I got past it: A convincing screen was not enough to trust the result. Checking the quarterly and month-to-date views against the database helped verify the figures; the newer release also went through its staging tool-choice gate before production.
- What I will learn next on my own: I want to test empty periods and partial-month comparisons in both clients, then check the panels as well as the selected tool.
