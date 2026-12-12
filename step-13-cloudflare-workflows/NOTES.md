# Step 13 notes: Durable jobs with Cloudflare Workflows

**Live MCP URL:** https://learn-mcp-step-13.osama-minhas333.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png), [claude-3.png](screenshots/claude-3.png), [claude-4.png](screenshots/claude-4.png), [claude-5.png](screenshots/claude-5.png), [claude-6.png](screenshots/claude-6.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png), [chatgpt-4.png](screenshots/chatgpt-4.png), [chatgpt-5.png](screenshots/chatgpt-5.png), [chatgpt-6.png](screenshots/chatgpt-6.png), [chatgpt-7.png](screenshots/chatgpt-7.png), [chatgpt-8.png](screenshots/chatgpt-8.png), [chatgpt-9.png](screenshots/chatgpt-9.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

- **The `generate_sales_report` Workflow** (`SalesReportWorkflow` in `src/report-workflow.ts`, binding `SALES_REPORT`, Workflow name `learn-mcp-step-13-sales-report`). It runs in the same Worker that serves `/mcp`. One run builds one company's report for one calendar year:

  | # | Step | What it does | What it saves |
  | --- | --- | --- | --- |
  | 1-12 | `read month 01` … `read month 12` | Reads one month of the company's orders from Neon (one page), already summed by Postgres: totals, revenue per product and per customer | The month page (small JSON) |
  | – | (build the summary) | Adds the 12 pages: totals, revenue by month, the top 10 products and customers, the best month | Nothing: pure arithmetic on saved results, so a replay gives the same answer |
  | 13 | `save report` | Writes the report to `report_results` in Neon, owned by the company | `{ saved: true }` |
  | – | `wait for approval` | `step.waitForEvent("report-approval", 7 days)`: the run sleeps, using no CPU, until `approve_report` sends the event | The event (who approved) |
  | – | `cool-off after approval` | `step.sleep` for 15 seconds, so a mistaken approval can still be stopped | – |
  | 14 | `publish` | Re-checks rights in D1 **right now**, then writes the decision: published, or refused with the reason | The decision |

  If no admin approves within 7 days, `waitForEvent` times out and a `record expiry` step writes `expired`.
- **Three tools**:
  - `start_sales_report` (`year`, default this year; 2000 to this year): records the report in Neon, creates the Workflow instance with the report ID as its instance ID and the tenant envelope as its params, and returns the `report_id` at once.
  - `get_report_status` (read-only): the state (`running`, `waiting_for_approval`, `publishing`, `published`, `refused`, `expired`, `failed`), the step reached ("step 5 of 15"), any error or reason, and the finished report.
  - `approve_report` (admins only): checks the report is `waiting_for_approval`, sends the approval event, and records "approval received".
- **Migration `0011_sales_reports.sql`**: `sales_reports`, `report_progress`, `report_results` and `report_decisions`. All four have `org_id` in every key, row-level security forced, and the connector role limited to SELECT and INSERT. A report's state is read from which rows exist, so nothing needs UPDATE.

## Durable execution, in plain words

A tool call must answer in seconds, but a year of orders is 12 database reads plus a wait for a person that can last days. A Workflow saves the result of every `step.do` as it finishes. If the Worker is redeployed or crashes halfway, the run resumes at the first unfinished step, and the finished steps are **not** run again: their saved results are replayed. While it waits (`step.waitForEvent`, `step.sleep`) the instance is hibernating, using no CPU and costing nothing, and any copy of the Worker can look it up by ID.

## Why each step is safe to retry (idempotent)

Workflows retry a failed step (here 3 times, exponential backoff from 5 seconds), and a step that was running when the Worker restarted runs again. So every step must give the same result if it runs twice:

- **`read month NN`** only reads, and the progress row it adds is keyed `(org_id, report_id, step)` with `ON CONFLICT DO NOTHING`.
- **`save report`** inserts into `report_results`, whose primary key is `(org_id, report_id)`, with `ON CONFLICT DO NOTHING`: a second run keeps the first copy.
- **`publish` / `record expiry`** insert into `report_decisions`, whose primary key allows **one** decision per report, then read back the stored decision. A repeat returns the decision already made instead of writing a second.
- **Step names are fixed strings**, never built from the time or a random number, because the name is how a resumed run finds its saved result.
- **A forged run fails at once.** If a run's params have no envelope, or name a report its company doesn't have, the step throws `NonRetryableError`, so it isn't retried for nothing.

## Authority at run time

The report is published long after it was started, and possibly days after the approval. So the `publish` step reads D1 at that moment: the person who started the report must still be a member, and the approver must still be an **admin**. If either has lost the right, the run ends as `refused` with a clear reason and nothing is published. The 15-second cool-off between approval and publishing also gives an admin time to stop a mistaken approval by removing or demoting the approver.

Tested for real, not mocked: `test/reports.test.ts` approves a report, demotes the approver during the cool-off, and checks the report ends `refused` ("the approver is no longer an admin of the company"). A second test removes the starter from the company before approval: also `refused`.

## Tenant isolation

- Every run carries the step 7 tenant envelope (`orgId`, `userId`, `requestId`) in its params, and every step's queries go through `forTenant` and the tenant router (`placementOf`), so a dedicated company's report is read from and saved to its own database.
- Every tool first looks the report up in the **caller's** company (`forTenant` plus row-level security), and only then asks Cloudflare about the instance. Another company's report ID, and the demo company's report by its exact ID, give exactly the same "No report with that ID in your company" answer as a random ID, for both `get_report_status` and `approve_report` (tested). Another company's approval attempt sends nothing, and the report stays waiting.
- No tool takes a company or user ID; the approver is the caller from the verified token.

## Limits and pricing (Workers Free plan)

- **CPU: 10 ms per step on the free plan.** That is why each month page is summed by Postgres (`GROUP BY`) and the step only passes a small result along.
- **Step result: at most 1 MiB.** A month page holds at most 500 products and 500 customers; past that the report says `partial: true`.
- **1,024 steps per Workflow, 100 concurrent instances per account, and completed runs kept 3 days.** One report uses 16 steps. After 3 days the instance is gone, but the report and its decision stay in Neon, and `get_report_status` reads them from there.
- **`waitForEvent` timeout: 1 second to 365 days.** I chose 7 days.
- Pricing: Workflows are included in Workers Free at this size (https://developers.cloudflare.com/workflows/reference/pricing/).

## Watching runs in the Cloudflare dashboard

**Compute (Workers) → Workflows → `learn-mcp-step-13-sales-report`.** Each run is listed by its instance ID, which is the `report_id`. Open one to see each step, its output, its retries and timings, and the run's status (`Running`, `Waiting`, `Complete`, `Errored`). The tools' log lines (and `report_publish_check`) are in the Worker's **Logs**.

**How to test that a failed step is retried.** `test/reports.test.ts` ("a failed step is retried") uses the Workflows test API: `introspectWorkflow(env.SALES_REPORT)`, then `mockStepError({ name: "read month 02" }, error, 2)` makes February's read fail twice, and `disableRetryDelays()` skips the waits. The run still finishes, with February's 300 in the report. Another test uses `forceEventTimeout` to check that an unapproved report expires.

## Tests (194 passing when built; 210 after the 2026-12-10 audit fixes, run again 2026-12-11)
`test/reports.test.ts` (new, 11 tests): the summary arithmetic; a full run through the three tools (start, 12 months read, saved, waiting, approved, published, decision stored with the approver); a year with no orders; a future year refused; a member can start and read but not approve; the demoted approver; the removed starter; another company's report invisible to both tools; the envelope and ownership of every run; a failed step retried; an expired report. The data matrix has rows for the three new tools, and the tools-list test their annotations. CI is in `.github/workflows/step-13.yml`.

## Resources

| Resource | Name |
| --- | --- |
| Worker | `learn-mcp-step-13` |
| Workflow | `learn-mcp-step-13-sales-report` (binding `SALES_REPORT`, class `SalesReportWorkflow`) |
| Queues | `learn-mcp-step-13-order-imports` and `learn-mcp-step-13-order-imports-dlq` (step 12's imports, kept) |
| D1 (sign-in) | `learn-mcp-step-13-auth` (the account's 10th and last free D1) |
| KV | `learn-mcp-step-13-tenant-kv` |
| Neon, shared | project `learn-mcp`, branch `step-11` (shared with steps 11 and 12) |
| Neon, dedicated | project `stockroom-enterprise`, branch `step-10` (shared with steps 10 to 12) |
| Hyperdrive | `learn-mcp-step-11` (shared tier) and `learn-mcp-step-10-enterprise` (dedicated tier), both caching off |

**Free-plan limits:** the account has 10 of 10 Hyperdrive configs, so with my approval step 13 reuses step 11's shared config and step 10's enterprise config with their Neon branches, as step 12 does. Migration 0011 only adds four tables, so steps 10 to 12 keep working, and each step has its own D1, so company IDs never overlap. Step 13 uses the last free D1; steps 14 to 16 are deployed on a second free Cloudflare account so that steps 1 to 13 stay live until they are graded.

## Trying it in Claude and ChatGPT

After seeding, each company has the 141 sample orders, all in 2026. The 2026 report should show **141 orders, 2,094 units, revenue 4,337,000 PKR**, best month **2026-09** (487,120), top product **Sella Rice 10kg** (815,900) and top customer **Lahore Mart** (715,460).

1. "Start a sales report for 2026."
2. "Check the report's status." Repeat until it says waiting for approval (a few seconds), then "Show me the report."
3. "Approve the report." (You are the admin of your company.)
4. After about 15 seconds: "Check the report's status again." It should say **published**.

## Users and data

- User 1 `<claude-user-email>`: shared tier, used in Claude. Seeded 2026-12-09 (141 orders, policies embedded).
- User 2 `<chatgpt-user-email>`, "Arman Businesses's company": dedicated tier, used in ChatGPT. Seeded 2026-12-09 (141 orders on the dedicated database, policies embedded).

## Results

- **Claude** (user 1, shared tier), `claude.png` to `claude-6.png`, every answer through the step 13 tools: `start_sales_report` returned report `c13ab5fa-fc9f-47c7-bbb1-e07c7a7af0b2` while it was still running (1 of 15 steps done). `get_report_status` then showed it waiting for an admin's approval with **141 orders, 2,094 units, 4,337,000 PKR**, best month September (487,120), top product Sella Rice 10kg (815,900) and top customer Lahore Mart (715,460), all as expected. `approve_report` re-checked that the user is an admin, and the last status check says **published**. The database records the decision `published` at 2026-12-09 08:00:51 UTC.
- **ChatGPT** (user 2, Arman, dedicated tier), `chatgpt.png` to `chatgpt-9.png`, every answer through the step 13 tools: its own report `6f2822a9-1c18-4668-8f58-e879ace3a197`, a different ID from user 1's. The status went from 0 to 5 of 15 steps, then to waiting for admin approval, with the same sample totals (141 orders, 4,337,000 PKR, 2,094 units, best month September; same top 10). "Approval submitted", then the check about 15 seconds later caught it at **publishing** (14 of 15, re-checking admin rights before it publishes). The dedicated database records the decision `published` at 2026-12-09 08:04:47 UTC, so the run finished. ChatGPT's screenshot only stops one check before the final state.
- **Tenant isolation:** each company's report has its own ID, and they live in different databases (shared and dedicated). Each client only ever saw its own report.

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 210 tests in the Workers runtime, including the cross-tenant suite
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-13-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8799/mcp (widgets and skills are rebuilt first)

npm run db:migrate:all -- --production          # Neon migrations on every tenant database, as the owner role
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run deploy                                  # learn-mcp-step-13 on Cloudflare
```

This fork keeps no Neon dev branches from step 10 on (Neon's free plan allows 10 branches), so local work runs against the Docker test database through `npm test`; `npm run dev` needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env` pointed at a branch you can write to.

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Import batches can't be lost (B).** The producer and the queue consumer now share one limit (500 characters per field, 20 columns). A bad row fails alone with a clear reason, and a batch the consumer can't read marks its rows failed instead of being dropped, so an import never stays "running" forever. Tests: `imports.test.ts` (501-character field, 30 columns, unreadable batch).
- **Authority at run time (C).** Membership is re-checked before each imported row, so a user removed mid-run has the rest refused; a demoted member can still import, since members may create orders. Tests: `imports.test.ts`.
- **`submit_draft` can't create two orders (D).** The order reference is fixed in the draft before the database commit, so a retry after a crash between the commit and the Durable Object cleanup returns the same order. Tests: `user-state.test.ts` (crash after the commit, concurrent retries, a changed draft).
- **Reports total customers by ID (F).** Two customers with the same name stay separate, and a renamed customer is counted once. Tests: `reports.test.ts`.
- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, and **210 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## Practice

1 C, 2 B, 3 A, 4 D, 5 B, 6 B, 7 A, 8 C, 9 D, 10 C

## Reflection

What I learned: I learned how a Workflow can save progress, wait for approval and resume later without keeping the original tool call open.
What was hard and how I got past it: An approval can become invalid while the report waits. Re-checking the starter's membership and the approver's current role immediately before publishing, with removal and demotion tests during the wait, made that rule enforceable.
What I will learn next on my own: I want to rebuild a small version myself and follow which steps replay after failure and which effects must remain idempotent.
