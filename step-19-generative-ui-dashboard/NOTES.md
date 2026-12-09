https://learn-mcp-step-19.osama-minhas-2.workers.dev/mcp

# Step 19 notes: the intent-driven sales dashboard

Staging: `https://learn-mcp-step-19-staging.osama-minhas-2.workers.dev/mcp`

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
  the once-a-minute re-send of a lost event does not run there.

## Users and data

Both signed up on **production** on 2026-12-09 (checked in D1 `learn-mcp-step-19-auth`:
two users, one company each), then seeded on 2026-12-10:

| Client | User | Company | Tier | Data |
| --- | --- | --- | --- | --- |
| Claude | `osama.minhas333@gmail.com` | Osama Minhas's company | shared (`HYPERDRIVE`) | 141 orders (2026-01-01 to 2026-12-28; 13 in December, 12 in November), 3 policy documents, 12 products embedded |
| ChatGPT | `armanbusinesses9@gmail.com` | Arman Businesses's company | dedicated (`HYPERDRIVE_ENTERPRISE`) | the same sample set, in its own database |

Neither company has a playbook yet, so the target panel says no target is set until an
admin sets one (`update_company_playbook`).

Run in `step-19-generative-ui-dashboard` with `../.env.account2` loaded:

1. `npm run db:seed -- osama.minhas333@gmail.com --production`
2. `npm run db:make-dedicated -- armanbusinesses9@gmail.com "Arman Businesses's company" --production`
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

_To be filled after the screenshots: Claude (user 1) and ChatGPT (user 2), two different
intents producing two different dashboards, checked against the audit log._

## Practice

_The learner's own answers go here._

## Reflection

_The learner's own three lines go here._
