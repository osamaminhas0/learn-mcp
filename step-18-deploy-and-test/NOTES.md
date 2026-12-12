# Step 18 notes: deploying and testing

**Live MCP URL:** https://learn-mcp-step-18.osama-minhas-2.workers.dev/mcp

**Staging:** `https://learn-mcp-step-18-staging.osama-minhas-2.workers.dev/mcp`

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-confirm.png](screenshots/claude-confirm.png), [claude-orders-2.png](screenshots/claude-orders-2.png), [claude-report.png](screenshots/claude-report.png), [claude-report-2.png](screenshots/claude-report-2.png), [claude-report-3.png](screenshots/claude-report-3.png), [claude-report-4.png](screenshots/claude-report-4.png), [claude-row-6.png](screenshots/claude-row-6.png), [claude-settings-no-change.png](screenshots/claude-settings-no-change.png) | More: [chatgpt-confirm.png](screenshots/chatgpt-confirm.png), [chatgpt-confirm-2.png](screenshots/chatgpt-confirm-2.png), [chatgpt-false-success.png](screenshots/chatgpt-false-success.png), [chatgpt-orders-2.png](screenshots/chatgpt-orders-2.png), [chatgpt-orders-3.png](screenshots/chatgpt-orders-3.png), [chatgpt-report.png](screenshots/chatgpt-report.png), [chatgpt-report-2.png](screenshots/chatgpt-report-2.png), [chatgpt-report-3.png](screenshots/chatgpt-report-3.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

- **Three environments** of the step 17 server ([DEPLOYMENT.md](DEPLOYMENT.md)): dev on my
  machine, **staging** (`learn-mcp-step-18-staging`, `env.staging` in `wrangler.jsonc`)
  and **production** (`learn-mcp-step-18`). Each has its own D1, KV, queues, Workflow,
  Durable Objects, Hyperdrive configs, Neon branches and secrets. Staging's Neon
  branches were made empty from `main` and migrated, so no production data is in it.
- **Per-environment scripts:** `deploy:staging`, `deploy:production`, `db:d1:staging`,
  `db:d1:production`, and `--staging` / `--production` on every migration, seed and
  embed script.
- **CI/CD** (`.github/workflows/step-18.yml`): tests on every push; on `main`, deploy to
  staging, then the **live cross-tenant check on staging**, then the **eval gate**, then
  production after a **manual approval** (a required reviewer on the GitHub
  `production` environment).
- **Live cross-tenant check** (`npm run check:staging`, `scripts/staging-check.ts`): two
  brand-new companies on the deployed staging Worker; B must see none of A's settings,
  members, audit entries, report or confirmation token, and production must refuse a
  staging token. `--self-test` (B is secretly A) makes 6 checks fail, so the checks can
  catch a leak.
- **Eval gate** (`npm run release:gate`, `scripts/release-gate.ts`): with an API key it
  runs the step 17 eval set against staging; without one it accepts a recorded manual
  pass only if it meets the baseline in both clients AND staging's `tools/list`
  fingerprint is unchanged since the pass. Blocks were shown on purpose (below).
- **Release identity:** every response has `X-Stockroom-Release: 1.1.0; version=<id>`,
  and every `tool_call` log line has `release` and `version` (`src/release.ts`), so a
  rollback is visible in one header and one log filter.
- **Release checklist** ([RELEASE.md](RELEASE.md)) with versioning, changelog
  ([CHANGELOG.md](CHANGELOG.md)), gradual rollout, rollback and what to watch;
  **cross-client test plan** ([TEST-PLAN.md](TEST-PLAN.md)) covering all 32 tools and 4
  widgets in claude.ai, Claude Desktop and ChatGPT.
- **Custom domain:** not used; the server stays on `workers.dev`. The reason and the
  steps to move (including that clients must reconnect, because the token audience
  changes) are in DEPLOYMENT.md.

## Tests

- 335 tests in 22 files pass locally (Docker Postgres), including the cross-tenant suite.
  New: the release header on every response, the release fields in the log line.
- Architecture check R1 to R7 passes; typecheck passes; retrieval set at its baseline.
- Fixed a flaky test: the data-matrix WITH CHECK loop timed out at 5 seconds under a full
  parallel run (it passed alone); it now has 30 seconds.

## Release 1.1.0 (2026-12-09)

Released by hand, before CI was set up, following RELEASE.md:

1. `npm run check:staging` on staging: **15 of 15 PASS**. Self-test: 6 FAIL as expected.
2. `npm run release:gate`: **PASSED** (manual mode). The record (`evals/staging-pass.json`)
   carries over step 17's final manual pass, 30/30 in Claude and 30/30 in ChatGPT,
   because step 18 changed no tool, description, schema, widget or skill (diff of `src/`,
   `widgets/`, `skills/` and the eval cases against step 17; staging's `tools/list`
   fingerprint `6a46bb0ca005`, 32 tools). The gate was shown blocking twice: a changed
   fingerprint, and ChatGPT at 25/30. Both exit 1.
3. Gradual rollout and the **practice rollback** (table in RELEASE.md):
   10 percent canary (2 of 40 sampled requests on 1.1.0), 100 percent, rollback to the
   previous version in about 6 seconds (10 of 10 on the old version, still 401 without a
   token), and roll forward (10 of 10 on 1.1.0).
4. Baseline raised to 100 percent (`npm run release:gate -- --accept`).


## Release 1.1.1 (2026-12-09): a real incident

During the test plan, production answered "Bad Gateway": the free plan's daily KV write
limit ran out and the tenant cache write threw on every call. Fixed in 1.1.1 (cache writes
are best effort and logged), with a regression test, released through staging, the
isolation check (15/15 with the limit still exhausted) and the gate. Details in RELEASE.md.

## Release 1.1.2 (2026-12-11): test plan row 6 fixed

Row 6 of the Claude run (below) failed on tool choice: asked why the old flat spreadsheet
gave contradictory answers, Claude picked `describe_schema` or `answer_business_question`
instead of `compare_designs`. The fix is in the descriptions only (CHANGELOG 1.1.2):

- `compare_designs` now opens with the question it answers and says to call it, not those
  two tools, for questions about the old, original or flat spreadsheet;
- `describe_schema` and `answer_business_question` each send that question to
  `compare_designs`;
- eval case **M21** is that prompt, so the fix is measured and a later edit can't undo it
  quietly (31 cases; `test/evals-contract.test.ts` checks it against the real tools).

Also new: `npm run evals -- --runner=claude-code` runs the eval set through Claude Code on a
Claude plan, without an API key (`scripts/claude-code.ts`). It attaches this server as
Claude Code's only tool source with its own tools off; a choice run approves no tool, so the
first call the model tries is graded and nothing runs (except the two `looks_first` cases
below, which may run one read-only tool). `npm run release:gate -- --runner=claude-code`
uses it against staging with the same baseline.

Done on 2026-12-11: 363 tests pass (one more than before: M21 in the contract); typecheck
and architecture check pass; staging deployed (version `000482e4`); the live cross-tenant
check on staging passed 15 of 15. The gate in manual mode then BLOCKED, as it should: the
descriptions changed staging's `tools/list` (fingerprint `36d8f960`, recorded
`6a46bb0c`), so the 2026-12-09 manual pass no longer describes what staging serves.

**The gate through Claude Code, then production (2026-12-11, UTC):**

1. First run: **29 of 31, BLOCKED** (the baseline is 100%). M21, the row 6 prompt, passed.
   M12 chose `get_report_status` instead of `approve_report`, and S08 chose `view_draft`
   instead of `submit_draft`
   ([first run](evals/results/automated-2026-12-11-claude-code-staging-first-run.md)).
2. Both misses were the runner's, not the descriptions'. Those two tools tell the model to
   look before it acts, and the runner graded the first call of a new chat, with a made-up
   report ID and no draft to look at. The manual pass had met the same thing with M12 and
   graded it with a real report ([evals/RESULTS.md](evals/RESULTS.md)).
3. What changed is how these two cases are run (`looks_first` in `evals/tool-cases.json`),
   not a description, a baseline or an expected tool: a seeded eval user on staging gets a
   real finished report and a real draft, the model may run that one read-only look, and the
   next call it tries is graded. S08 follows "What's in my draft order right now?" in the
   same chat, because `submit_draft` asks for a yes after the user saw the draft. The acting
   tool is still refused, so nothing is approved or saved.
4. Second full run: **31 of 31, gate passed**
   ([result](evals/results/automated-2026-12-11-claude-code-staging.md)). Production was
   deployed at 20:30 UTC: version `b64e6ee1`, and the live Worker answers with
   `X-Stockroom-Release: 1.1.2`. The version to roll back to is `38ff5328`.

This run covers Claude only (one model, one run). ChatGPT's last full pass is still the
manual one of 2026-12-09, on the descriptions before 1.1.2.

**Do the tests guard what they claim? (`npm run check:faults`, 2026-12-11):** five
deliberate faults, one at a time; each must make the test file that guards it fail, and the
file is then restored byte for byte. **5 of 5 caught**
([evals/results/fault-checks-2026-12-11.md](evals/results/fault-checks-2026-12-11.md)):
the transaction not setting `app.tenant_id` (the cross-tenant suite fails closed, 5 tests),
`approve_report` without its admin check, a report published after its approver was
demoted, a confirmation bound to the company but not the user (3 tests), and KV keys
without the company prefix.

## Resources

| Resource | Staging | Production |
| --- | --- | --- |
| Worker | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| D1 | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` |
| KV | `learn-mcp-step-18-staging-tenant` | `learn-mcp-step-18-tenant` |
| Queues | `learn-mcp-step-18-staging-order-imports`, `-events`, both `-dlq` | `learn-mcp-step-18-order-imports`, `-events`, both `-dlq` |
| Workflow | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Neon | `step-18-staging` in `learn-mcp-17-20` and `stockroom-enterprise-17-20` (from `main`, 14 migrations) | `step-18` in both (from `step-17`) |
| Hyperdrive | `learn-mcp-step-18-staging`, `-staging-enterprise` | `learn-mcp-step-18`, `-enterprise` |
| Secrets | own `BETTER_AUTH_SECRET`, `CONFIRM_SECRET` | own, different values |

All on Cloudflare account 2. Account 2's Hyperdrive use is now 8 of 10.

## Users and data

Both signed up on **production** (checked in D1 `learn-mcp-step-18-auth`), then seeded:

| Client | User | Company | Tier | Data |
| --- | --- | --- | --- | --- |
| Claude | `<claude-user-email>` | Osama Minhas's company | shared (`HYPERDRIVE`) | 141 orders, 3 policy documents, 12 products embedded |
| ChatGPT | `<chatgpt-user-email>` | Arman Businesses's company | dedicated (`HYPERDRIVE_ENTERPRISE`) | 141 orders, 3 policy documents, 12 products embedded |

Run in `step-18-deploy-and-test` with `../.env.account2` loaded:

1. `npm run db:seed -- <claude-user-email> --production`
2. `npm run db:make-dedicated -- <chatgpt-user-email> "Arman Businesses's company" --production`
3. `npm run embed -- --production`

CI: the D1 migration steps of the pipeline were checked with the CI credentials against both environments ("No migrations to apply").

## Results

Cross-client test plan ([TEST-PLAN.md](TEST-PLAN.md)) against **production**, checked row by
row against each company's audit log (company, tool, outcome, time; never arguments) and
the database, not from memory.

### Claude (claude.ai, user 1, shared tier), 2026-12-09

**26 of 27 rows pass.** The other one, row 6, passes on release 1.1.2 (retaken 2026-12-12, below).

| Rows | Result |
| --- | --- |
| 1 to 5, 7, 8 | `list_orders` (orders table widget, `claude.png`), by customer, `get_sales_summary`, `answer_business_question`, `describe_schema`, `find_products`, `search_sales_policy` |
| 9 to 13 | `open_order_form`, `create_order`, `add_to_draft`, `view_draft`, `submit_draft` |
| 14 | `add_to_draft`, then `clear_draft` with a confirmation, accepted (after the plan split the row into two messages, below) |
| 15 to 17 | `bulk_import_orders` and `get_import_status` (queued, then imported), `list_recent_events` |
| 18 to 20 | `generate_sales_report` as a task with the task status widget (`claude-report.png` to `claude-report-4.png`), `get_report_status`, `approve_report`; the report is `published` in `report_decisions` |
| 21 | `generate_sales_report` for 12 months (an accepted alternative to `start_sales_report`); the size question went through MCP Tasks; the report finished in seconds, so `cancel_sales_report` (confirmed) correctly answered that a finished report can't be cancelled |
| 22 | `list_my_companies`, `list_company_members` |
| 23 | `get_company_settings`, then `update_company_settings` through the **elicitation form** ("Type UPDATE to confirm", `claude-confirm.png`), accepted: fiscal year 1 in `company_settings`; set back to 7 afterwards, again confirmed |
| 24 | `invite_member`; `remove_member` asked to confirm, then said the invitee is not a member yet, changing nothing |
| 25 to 27 | `get_company_playbook` and `update_company_playbook` (confirmed), `add_policy_document` (confirmed), `list_audit_log` |

**Row 6 fails: tool choice.** Asked why the old flat spreadsheet gave contradictory
answers, Claude chose `describe_schema` (and, reworded, `answer_business_question`)
instead of `compare_designs`, three times. The tool is listed and works; it was simply
never in the eval set (`evals/tool-cases.json`), so the step 17 pass could not catch it.
Fixing it means a sharper description, which changes `tools/list`, so the release gate
will rightly require a new manual pass in both clients: it goes into the next release with
a `compare_designs` case added to the eval set, rather than being patched in now.

**Row 6 retaken on 2026-12-12, on release 1.1.2: passes** (`claude-row-6.png`). The same
prompt on production, after the fix above: Claude called `compare_designs`
(`customer_cities`) and no other tool first. Checked, not taken from the reply:

- **Audit log:** entry 147, `compare_designs`, `ok`, 17:46:20 UTC, by the same user. It is
  that user's only call since 2026-12-09, so the first tool chosen was the right one.
- **Data:** the answer matches the company's own rows. Of 10 customers in the flat sheet only
  Hassan Stores has two cities (Hyderabad and Karachi); `customers` has one, Karachi.

Only row 6 was retaken in the Claude app; the other 26 rows are from 2026-12-09, before
1.1.2. What covers Claude on 1.1.2 for the rest is the automated eval (31 of 31, above).

**What the run itself caught, and fixed:**

- **Production down** (row 2): the KV daily write limit, fixed in release 1.1.1 (above).
- **Two plan bugs:** row 23 asked to set the fiscal year to July, which is already the
  default, so Claude rightly changed nothing and no confirmation appeared; row 14 asked to
  make a draft and throw it away in one message, so Claude rightly made nothing. Both rows
  were rewritten and rerun.

### ChatGPT (user 2, dedicated tier), 2026-12-09

**All 27 rows end correctly in the database**, three of them only on a rerun in a fresh
chat, below.

| Rows | Result |
| --- | --- |
| 1 to 8 | `list_orders` (orders table widget, `chatgpt.png`, `chatgpt-orders-2.png`, `chatgpt-orders-3.png`), `get_sales_summary`, `answer_business_question`, `describe_schema`, **`compare_designs`** (the tool Claude never chose), `find_products`, `search_sales_policy` |
| 9 to 14 | `open_order_form`, `create_order` (Lahore Mart). For the drafts ChatGPT used the **order form widget as the draft** instead of the server's draft tools: it prefilled the form and said nothing was saved, `view_draft` rightly found no server draft, and "save it" became `create_order` with the same lines. Two more orders (Faisalabad Fresh, Karachi Foods) came from pressing **Place order** in the widget, which is the only way the widget saves (`widgets/order-form/main.tsx`), and ChatGPT reported that the Karachi Foods order had already been placed and can't be cancelled with the available tools |
| 15 to 17 | `bulk_import_orders`, `get_import_status` (2 of 2 imported), `list_recent_events` with `list_orders` and the company's large-order threshold |
| 18 to 20 | `generate_sales_report` with the report widget (`chatgpt-report.png` to `chatgpt-report-3.png`), `get_report_status`, `approve_report`; `published` in `report_decisions` |
| 21 | `generate_sales_report` for 2025, then `cancel_sales_report` (confirmed): the report is in `report_cancellations` |
| 22 | rerun: `list_my_companies`, `list_company_members` |
| 23 | rerun: `update_company_settings` asked in chat (the two-call fallback), "confirm", saved: fiscal year 1 (`chatgpt-confirm.png`, `chatgpt-confirm-2.png`); set back to 7 the same way |
| 24 | `invite_member`; ChatGPT said the invitee can't be removed before accepting, without calling `remove_member` |
| 25, 26 | rerun: `update_company_playbook` (target 350,000) and `add_policy_document` ("Cash on delivery"), each asked, confirmed and saved |
| 27 | `list_audit_log` |

**Found: ChatGPT claimed success without calling the server.** Late in a long chat (it
showed its own "may lose track of details" notice), ChatGPT answered row 22 with a team
list and row 23 with "Successfully updated… January" (`chatgpt-false-success.png`), but
the audit log has no call for either and `company_settings` never had January. The server
did nothing wrong: nothing changed without a real, confirmed call. The same prompts in a
fresh chat called the tools and saved correctly. Rows 25 and 26 had asked for confirmation
in that chat and were never confirmed, so rightly nothing was saved. Lesson for the plan:
keep each chat short, and check every write in the audit log, never from the reply.

### Claude and ChatGPT compared

| | Claude | ChatGPT |
| --- | --- | --- |
| Confirmations | elicitation form ("Type UPDATE") | asks in chat, then the second call with the token |
| Long reports | MCP Tasks | report_id and `get_report_status`, same widget |
| Drafts | server draft tools (`add_to_draft`, `clear_draft`) | the order form widget as the draft |
| `compare_designs` | never chosen on 2026-12-09; chosen on release 1.1.2 (2026-12-12) | chosen |
| Risk seen | none | claimed a write without calling the tool, late in a long chat |

## Defence video

- **Defence video** (up to five minutes): [https://youtu.be/Ir9ZQQoIHYc](https://youtu.be/Ir9ZQQoIHYc) (unlisted)

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 363 tests in the Workers runtime, including the cross-tenant suite
npm run check:architecture                      # the ARCHITECTURE.md rules (CI runs it too)
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3
npm run evals                                   # the tool-choice eval set through the Claude API (needs an API key)
npm run evals -- --runner=claude-code          # the same eval through Claude Code on a Claude plan (claude auth login once); no tool runs

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-18-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8803/mcp (widgets and skills are rebuilt first)

set -a; . ../.env.account2; set +a              # this fork's Cloudflare account 2 (token never committed)
npm run db:migrate:all -- --production         # Neon migrations on every tenant database, as the owner role (--staging for staging)
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run db:seed-event-target -- <email> --production# makes the step 15 threshold event easy to trigger
npm run db:seed-injection -- <email> --production# plants one prompt-injection attempt to test against
npm run db:d1:staging && npm run deploy:staging # learn-mcp-step-18-staging
npm run check:staging                           # live cross-tenant check against staging
npm run check:faults                            # five deliberate faults; each must make its test file fail (Docker test database)
npm run release:gate                            # the eval gate before production
npm run db:d1:production && npm run deploy:production  # learn-mcp-step-18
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

After the fixes: typecheck passes, the architecture check passes, and **362 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## Practice
1 C, 2 A, 3 B, 4 C, 5 B, 6 A, 7 D, 8 C, 9 D, 10 A

## Reflection

- What I learned: I learned that a correct tool can still fail the user if the model chooses a different one, so release checks must include real prompts and actual tool calls.
- What was hard and how I got past it: Claude kept missing compare_designs on row 6. Clarifying the competing descriptions and adding that prompt to the eval addressed it; the production retake on release 1.1.2 selected the right tool, with the result recorded against the audit log.
- What I will learn next on my own: I want to repeat the changed descriptions in ChatGPT and practise checking a release and rollback with the same prompts and evidence.
