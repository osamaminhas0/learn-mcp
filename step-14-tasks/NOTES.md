# Step 14 notes: Long-running work with Tasks

**Live MCP URL:** https://learn-mcp-step-14.osama-minhas-2.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png), [claude-3.png](screenshots/claude-3.png), [claude-4.png](screenshots/claude-4.png), [claude-5.png](screenshots/claude-5.png), [claude-6.png](screenshots/claude-6.png), [claude-7.png](screenshots/claude-7.png) | More: [chatgpt-10.png](screenshots/chatgpt-10.png), [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png), [chatgpt-4.png](screenshots/chatgpt-4.png), [chatgpt-5.png](screenshots/chatgpt-5.png), [chatgpt-6.png](screenshots/chatgpt-6.png), [chatgpt-7.png](screenshots/chatgpt-7.png), [chatgpt-8.png](screenshots/chatgpt-8.png), [chatgpt-9.png](screenshots/chatgpt-9.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

The step 13 sales report Workflow, now exposed as an **MCP task** (the Tasks extension, `io.modelcontextprotocol/tasks`, protocol revision 2026-07-28), with the step 13 tools kept as the fallback.

- **`generate_sales_report`** (`from_month`, `to_month`, both `YYYY-MM`, at most 24 months, not after this month; with neither, the last 12 months). It records the report in Neon, starts the Workflow run, and then:
  - for a client that **declares the Tasks extension** on the request, returns a `CreateTaskResult` at once (`resultType: "task"`, `taskId`, `status`, `statusMessage`, `createdAt`, `lastUpdatedAt`, `ttlMs: null`, `pollIntervalMs: 3000`);
  - for any other client, returns a normal tool result with the `report_id` and the next step to take.
- **Task methods** (`src/tasks.ts`), registered on the same stateless server:
  - `tasks/get`: the task, plus `inputRequests` while it waits for the user, `result` (the report, as a tool result) once it is done, or `error` if the run failed.
  - `tasks/update`: carries the user's answer to the size question (`inputResponses.confirm_size`).
  - `tasks/cancel`: records the cancellation in Neon, then terminates the Workflow instance.
- **Fallback tools** for clients without Tasks: `start_sales_report` (step 13, one calendar year), `get_report_status`, `confirm_report_size` (the plain-tool answer to the size question) and `cancel_sales_report` (the plain-tool cancel). `approve_report` (admins) still publishes a saved report, as in step 13.
- **A `TaskStatus` widget** (`widgets/task-status/`, MCP Apps, on `generate_sales_report` and `get_report_status`): a progress bar of months read, **Run** / **Don't run** buttons while the report waits for confirmation, a **Cancel** button while it runs, and then the totals, top products and top customers. It refreshes itself by calling `get_report_status` through the host every 3 seconds while the report is still moving.
- **Migration `0012_report_tasks.sql`**: a report period on `sales_reports` (`first_month`, `month_count`, both NULL for step 13's yearly rows, so no UPDATE was needed), `report_confirmations` (the starter's one answer) and `report_cancellations` (why a task ended early). Both new tables have `org_id` in every key, row-level security forced, and the connector limited to SELECT and INSERT.

## The task lifecycle

| Report state (Neon + Workflow) | Task status | What `tasks/get` adds |
| --- | --- | --- |
| `waiting_for_confirmation` (over 12 months, no answer yet) | `input_required` | `inputRequests.confirm_size`: an `elicitation/create` form asking to confirm the size |
| `running` | `working` | `statusMessage`: "Read 5 of 18 months" (Tasks has no progress notifications; progress goes in the status message) |
| `waiting_for_approval`, `publishing`, `published`, `refused`, `expired` | `completed` | `result`: the report as a tool result (text plus `structuredContent`) |
| `cancelled` | `cancelled` | `statusMessage` with the reason |
| `failed` | `failed` | `error`: a JSON-RPC error (`-32603`) |

The task's job is to **build** the report, so it is `completed` once the report is saved. Publishing is a separate, admin-only decision (`approve_report`), exactly as in step 13.

## How a task handle maps to a Workflow run

The task handle **is** the `report_id`, which is also the Workflow instance ID. There is no task table and nothing in memory: every `tasks/get` reads the report from Neon (the source of truth) and asks Cloudflare for the instance's status, so any copy of the stateless Worker can answer for any task. `ttlMs` is `null` because the report and how it ended stay in Neon even after Cloudflare drops a finished instance (3 days on the free plan).

## Confirming a large report (input_required)

A report over 12 months reads a lot of data, so the Workflow's first step after starting is a wait: `step.waitForEvent("wait for size confirmation", { type: "report-size-confirmation", timeout: "1 day" })`. Meanwhile `tasks/get` shows `input_required` with this form: *"This sales report covers 18 months (2025-07 to 2026-12), more than a year of orders. … Run it?"* and one boolean field.

When the answer comes (`tasks/update`, or `confirm_report_size`):

1. The server checks the task is in the caller's **company** and that the caller is the **user who started it**. Anyone else gets an error and the task keeps waiting.
2. The answer is stored in Neon (`report_confirmations`, one per report), and only then is the Workflow woken. The event says only "look now"; it carries no answer.
3. **Authority at run time:** the Workflow's `check the answer` step reads the answer from Neon, checks it is a "yes" from the starter, and checks in D1 **at that moment** that the starter is still a member of the company. If any check fails, it records a cancellation with a clear reason, and not one month is read.

A "no" cancels the report at once and terminates the run. No answer within a day cancels it too ("nobody confirmed the 18-month report within 1 day").

## Client support (as of 2026-12-09)

- **Claude (claude.ai, Claude Desktop):** Anthropic announced on November 24, 2026 that Tasks is generally available in Claude and Claude Code on the Pro, Max and Ultra plans, and still rolling out to Team and Enterprise (step README). The client support matrix (https://modelcontextprotocol.io/extensions/client-matrix) shows Claude's cells as icons that I could not read as text, so I record the announcement as the source. If Claude doesn't run the tool as a task, it gets the plain tool result and the fallback tools work.
- **ChatGPT:** the matrix shows no Tasks support for ChatGPT (its only extension entries are Skills "Partial" and Events "Webhook"). ChatGPT therefore uses the fallback: `generate_sales_report` returns a normal result, the model asks the user to confirm and calls `confirm_report_size`, then follows the report with `get_report_status` (and the TaskStatus widget updates itself).
- The server only answers with a task when the request declares the extension in `_meta["io.modelcontextprotocol/clientCapabilities"].extensions`, as the extension requires.

**SDK notes (`@modelcontextprotocol/server` 2.4.0):** a tool may return `resultType: "task"` (the SDK passes a non-`complete` resultType through on `tools/call`), but it adds an empty `content: []` to the CreateTaskResult. Clients go by `resultType`, so this is harmless. The SDK also lifts `inputResponses` out of the `tasks/update` params into the request context, so the handler reads them from there.

## Tenant isolation

- `tasks/get`, `tasks/update` and `tasks/cancel` all start with `findReport` under `forTenant` and row-level security. A task ID from another company, the demo company's task by its exact ID, a made-up UUID and a malformed ID all get the same `-32602 "Task not found."`, so a probe learns nothing, and Cloudflare is never asked about another company's instance (tested).
- Another company's `tasks/update` ("yes") and `tasks/cancel` change nothing: the task keeps waiting and its Workflow keeps running (tested).
- Every run carries the tenant envelope (`orgId`, `userId`, `requestId`) and re-checks the starter in D1 before reading data.
- Within a company, only the starter may answer the size question; the starter or a company admin may cancel.

## Tests (210 passing when built; 230 after the 2026-12-10 audit fixes; 231 after the 2026-12-12 KV fix)
`test/tasks.test.ts` (new, 13 tests):

- a Tasks client gets a task handle with the right fields; `tasks/get` ends `completed` with the report (530 PKR from the fixture) as its result;
- a client without the extension gets a plain tool result;
- the server advertises the extension;
- over 24 months, a future month and a reversed range are refused;
- an 18-month task shows `input_required` with the elicitation form, reads nothing, then runs all 18 months after `tasks/update`;
- a decline cancels before anything is read;
- another member of the same company can't answer;
- **authority at run time:** the starter's "yes" is on record, the starter is removed, the Workflow is woken: the task ends `cancelled` ("no longer a member of the company, so it was not run"), with 0 months read;
- the fallback tools `confirm_report_size` and `cancel_sales_report`;
- **cancel terminates the Workflow run** (instance status `terminated`), and a finished task can't be cancelled;
- **cross-tenant:** another company's `tasks/get`, `tasks/update` and `tasks/cancel` are refused and change nothing.

`test/reports.test.ts` (step 13's 11 tests) still passes on the new period model. The data matrix has rows for the three new tools, the tools-list test their annotations, and the widget test the TaskStatus page. CI is in `.github/workflows/step-14.yml`.

## Resources

Steps 14 to 16 are deployed on a **second Cloudflare account** (its own free-plan quotas), because the first account's 10 D1 databases and 10 Hyperdrive configs are used by steps 1 to 13, which must stay live until they are graded. Nothing below is shared with an earlier step.

| Resource | Name |
| --- | --- |
| Worker | `learn-mcp-step-14` (account 2, `osama-minhas-2.workers.dev`) |
| Workflow | `learn-mcp-step-14-sales-report` (binding `SALES_REPORT`, class `SalesReportWorkflow`) |
| Queues | `learn-mcp-step-14-order-imports` and `learn-mcp-step-14-order-imports-dlq` |
| D1 (sign-in) | `learn-mcp-step-14-auth` |
| KV | `learn-mcp-step-14-tenant` |
| Neon, shared | project `learn-mcp`, branch `step-14` (from `step-11`) |
| Neon, dedicated | project `stockroom-enterprise`, branch `step-14` (from `step-10`) |
| Hyperdrive | `learn-mcp-step-14` (shared tier) and `learn-mcp-step-14-enterprise` (dedicated tier), both caching off |

Migration 0012 is applied to both `step-14` branches, and the `app_connector` password was set on those branches only, so steps 10 to 13 keep their own passwords and keep working.

## Trying it in Claude and ChatGPT

After seeding, each company has the 141 sample orders, all in 2026. Any report that covers all of 2026 should show **141 orders, 2,094 units, revenue 4,337,000 PKR**, best month **2026-09** (487,120), top product **Sella Rice 10kg** (815,900) and top customer **Lahore Mart** (715,460).

1. "Generate a sales report from July 2025 to December 2026." That is 18 months, so it asks you to confirm. Say yes (Claude with Tasks shows a form; ChatGPT asks in chat and calls `confirm_report_size`).
2. "How is the report going?" until it is done (a few seconds), then "Show me the report."
3. To see cancelling: "Generate a sales report from January 2025 to June 2026", then, while it waits for your answer, "Cancel that report." Its status becomes **cancelled**.

## Users and data

- User 1 `<claude-user-email>`: shared tier, used in Claude. Seeded 2026-12-09 (141 orders, policies embedded).
- User 2 `<chatgpt-user-email>`, "Arman Businesses's company": dedicated tier, used in ChatGPT. Seeded 2026-12-09 (141 orders on the dedicated database, policies embedded).

## Results

- **Claude** (user 1, shared tier), `claude.png` to `claude-7.png`, every answer through the step 14 tools: `generate_sales_report` opened the **TaskStatus card**: "Sales report 2025-07 to 2026-12, 18 months, waiting for confirmation… Nothing has been read yet", with **Run the 18-month report** / **Don't run it**. After the confirmation (`confirm_report_size`, report `238a2190-9245-4b83-b067-10ef08c9eb7a`), `get_report_status` showed the card finished at **waiting for approval**: **4,337,000 PKR from 141 orders (2,094 units), best month 2026-09**, top product Sella Rice 10kg (815,900), top customer Lahore Mart (715,460), with July to December 2025 at zero (the sample data is all in 2026). The shared database holds the saved result.
- **ChatGPT** (user 2, Arman, dedicated tier), `chatgpt.png` to `chatgpt-10.png`, every answer through the step 14 tools, by the fallback (ChatGPT has no Tasks support, see Client support): its own report `b1d79583-768c-43cf-bb6b-b9abf78c4464`, "Awaiting confirmation" for 18 months. After "Yes", the TaskStatus card showed it **running, 7 of 21 steps (7 of 18 months read, reading January 2026)**, then **finished**: the same sample totals (141 orders, 4,337,000 PKR, 2,094 units, best month September 2026 at 487,120) and the month table. A second report, January 2025 to June 2026 (`72a6d983-acab-4063-b680-c1291b65249a`), waited for confirmation, and "cancel the report" made it **Cancelled**: "No report data was read". The dedicated database records the cancellation, "Cancelled by the user who started it.", with no result saved.
- **Tenant isolation:** each company's reports have their own IDs and live in different databases (shared and dedicated). Neither client saw the other's report. The cross-tenant `tasks/get`, `tasks/update` and `tasks/cancel` refusals are covered by the tests above.

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 231 tests in the Workers runtime, including the cross-tenant suite
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-14-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8800/mcp (widgets and skills are rebuilt first)

set -a; . ../.env.account2; set +a              # this fork's Cloudflare account 2 (token never committed)
npm run db:migrate:all -- --production          # Neon migrations on every tenant database, as the owner role
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run deploy                                  # learn-mcp-step-14 on Cloudflare
```

This fork keeps no Neon dev branches from step 10 on (Neon's free plan allows 10 branches), so local work runs against the Docker test database through `npm test`; `npm run dev` needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env` pointed at a branch you can write to.

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Import batches can't be lost (B).** The producer and the queue consumer now share one limit (500 characters per field, 20 columns). A bad row fails alone with a clear reason, and a batch the consumer can't read marks its rows failed instead of being dropped, so an import never stays "running" forever. Tests: `imports.test.ts` (501-character field, 30 columns, unreadable batch).
- **Authority at run time (C).** Membership is re-checked before each imported row, so a user removed mid-run has the rest refused; a demoted member can still import, since members may create orders. Tests: `imports.test.ts`.
- **`submit_draft` can't create two orders (D).** The order reference is fixed in the draft before the database commit, so a retry after a crash between the commit and the Durable Object cleanup returns the same order. Tests: `user-state.test.ts` (crash after the commit, concurrent retries, a changed draft).
- **Cancellation is the database's decision (E).** Save and cancel take the same advisory lock, so a report is never both cancelled and saved; a cancelled run reads and saves nothing more, and a failed Workflow `terminate()` is logged instead of ignored. Tests: `tasks.test.ts` (4 race cases).
- **Reports total customers by ID (F).** Two customers with the same name stay separate, and a renamed customer is counted once. Tests: `reports.test.ts`.
- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, and **230 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## KV limit fix (2026-12-12)

On 2026-12-12 this account ran out of the free plan's 1,000 KV writes a day (`KV put() limit exceeded for the day.` in the Worker's logs). It was found on step 15, where Claude signed in but could not finish connecting; this step had the same code.

- **Why the limit ran out.** The limit is for the whole account, which steps 14 to 19 share. This step has no job that ran every minute, but steps 15 to 19 did, and they used up the writes. Since the same day they run every six hours (step 15's NOTES, Neon compute hours fix), which also lets this step's database sleep: it is shared with steps 15 and 16.
- **Why that broke the server.** The failed cache write threw, although the answer had already been read from the database.
- **The fix,** the same as step 18's: KV writes are best effort (`src/cache.ts`), so a failed write is logged without the company ID and the request goes on. The placement is now cached for five minutes instead of 60 seconds, which means fewer writes.
- **What it does not fix:** the limit can still run out, because the relays of steps 15 to 19 together still write more than 1,000 times a day. The server then reads the placement from the database on a cache miss, which is slower but correct.
- **Test:** `cache.test.ts` makes every KV write fail. Before the fix it failed with the same error as the live server; now the tools answer from the database.
- **Live:** deployed on 2026-12-12 (version `03d8cdbc`). The live `/mcp` answers 401 without a token and serves its protected-resource metadata, and the Worker's logs show no exception since. No signed-in call has been made on this version yet.

## Practice

1 B, 2 D, 3 A, 4 B, 5 C, 6 A, 7 D, 8 C, 9 D, 10 A

## Reflection

What I learned: I learned how a task handle maps to stored Workflow progress, and that checking its status still depends on a reliable request path.
What was hard and how I got past it: The cache-limit incident exposed the same vulnerable code in this step. Making cache writes best effort and keeping placement cached for five minutes removed that dependency; the regression test checks that tools still answer when KV writes fail.
What I will learn next on my own: I want to trace task cancellation and status polling through failures, including what happens when the database itself is unavailable.
