# Step 17 notes: Testing, evals and observability

**Live MCP URL:** https://learn-mcp-step-17.osama-minhas-2.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png), [claude-3.png](screenshots/claude-3.png), [claude-4.png](screenshots/claude-4.png), [claude-5.png](screenshots/claude-5.png), [claude-6.png](screenshots/claude-6.png) |  |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

Where to look when something breaks is in **[OBSERVABILITY.md](OBSERVABILITY.md)**. The server's boundaries and the check that enforces them are in **[ARCHITECTURE.md](ARCHITECTURE.md)**. The eval set and its results are in **[evals/](evals/RESULTS.md)**.

## What I built

- **Test plan, in three layers.** Each catches what the others can't:
  - *Unit tests* (pure functions: the tenant helpers, the log line builder, `traced`, error naming, the CSV parser, the confirmation codec) catch a wrong rule fast and without a database.
  - *Integration tests over MCP* (the real Worker in the Workers runtime through `@cloudflare/vitest-plugin`, a real Postgres with pgvector, real OAuth tokens, real `tools/list` and `tools/call`) catch what breaks only when the pieces meet: auth, row-level security, the queue consumer, the Workflow, Tasks, Events, widgets, Durable Objects and per-user isolation. The cross-tenant suite (`test/tenancy/`) is part of this layer.
  - *Evals* (a real model choosing from the real tool descriptions) catch what no test can: a reworded description that makes the model stop choosing a tool.
- **Eval set** (`evals/tool-cases.json`): 30 prompts, 20 from a manager and 10 from staff, each with the expected tool, the argument values that must be right, the widget its tool shows, and an acceptable second tool where two really overlap. Eight read-only cases are marked `live`.
- **Automated eval run** (`npm run evals`, `scripts/evals.ts`): signs in to the live server as a test-only eval user, reads its real `tools/list`, asks Claude each prompt with no forced tool choice, and grades the `tool_use` blocks (not the text). `--live` runs the read-only cases end to end through the Claude API's MCP connector, with an allowlist of read-only tools so an eval can never change data. Writes `evals/results/automated-<date>.md` and `.json`, prints the cost, fails below 90 percent.
- **Eval contract test** (`test/evals-contract.test.ts`): free and in CI. Every case names a real tool, real argument names and enum values, the right widget, and live cases are read-only. A renamed tool fails here instead of in a paid run.
- **Structured logs** (`src/log.ts`): one JSON line per tool call with company, user, request ID, tier, tool, `read`/`write`, outcome, error type and duration. Never arguments, emails, product text or tokens. Every other `console` call is JSON too (rule R7); one unstructured log in `server.ts` was fixed.
- **Traces** (`src/trace.ts`, `observability.traces` in `wrangler.jsonc`): Workers traces on at 100 percent, plus custom spans `mcp.tool <name>`, `neon.transaction`, `neon.connect`, `queue.send`, `workflow.create` and `workflow.sendEvent`, each with attributes and an error status on failure.
- **Architecture** (`ARCHITECTURE.md`, `scripts/check-architecture.sh`, `test/architecture.test.ts`): seven rules I decided (R1 to R7: only `db.ts` touches the driver and transactions, only `tenant.ts` builds `org:` names, one file per secret, no company or user ID in tool inputs, widgets stay outside the server, structured logs). The check fails, naming rule, file and line, and also fails if a folder is missing or a search errors.
- **CI** (`.github/workflows/step-17.yml`): on every push and pull request touching this step: the architecture check, the widget build, the typecheck, all tests (including the cross-tenant suite) and the retrieval question set.

## Tests (333 passing when built, 22 files; 359 after the 2026-12-10 audit fixes; 360 after the 2026-12-12 KV fix)
Step 16 had 283. New in step 17:

- `test/observability.test.ts`: the exact log fields of a real `list_orders` call; a failing `create_order` logs `kind: "write"`, `outcome: "error"`; no argument, email, token or product name in any log line; `traced` returns the result and rethrows; error naming.
- `test/evals-contract.test.ts`: the 30 cases against the real `tools/list`.
- `test/architecture.test.ts`: rule R5 on the real advertised schemas, at any depth, plus a check that the schema walker really finds a planted nested `orgId`.

## The architecture check failing on purpose

On 2026-12-09 I added a direct import of the database driver to the top of `src/orders.ts` (a tool module), ran `npm run check:architecture`, then undid the edit without committing. It printed:

```text
FAIL [R1 only db.ts imports the database driver] src/orders.ts:1: import { Client } from "pg"; // DELIBERATE VIOLATION for the step 17 demo, undone right after
FAIL [R1 only db.ts opens a database connection] src/orders.ts:2: export const bypass = () => new Client({});

Architecture check FAILED: 2 crossing(s). See ARCHITECTURE.md. Fix the code, or change the rule in its own reviewed commit.
exit=1
```

After the undo it passed again: `Architecture check passed: rules R1 to R7 hold in src/ and widgets/.` The rules and the code are in separate commits.

## Eval without an API key (added 2026-12-11)

`npm run evals -- --runner=claude-code` sends the same 30 cases through Claude Code (`claude -p`) on a Claude plan instead of the Claude API (`scripts/claude-code.ts`): this server is Claude Code's only MCP server, its own tools (files, shell, web) are off, and a choice run approves no tool, so the first call the model tries is graded and nothing runs. `--live` approves only the read-only tools. Results go to `evals/results/automated-<date>-claude-code.md`.

## Resources

Step 17 runs on the **second Cloudflare account** (subdomain `osama-minhas-2`). The old Neon enterprise project is full (10 of 10 branches), so steps 17 to 20 use **two new Neon projects**, one branch per step, and nothing from steps 1 to 16 was touched.

| Resource | Name |
| --- | --- |
| Worker | `learn-mcp-step-17` (account 2) |
| Secrets | `BETTER_AUTH_SECRET`, `CONFIRM_SECRET` |
| Queues | `learn-mcp-step-17-order-imports`, `-order-imports-dlq`, `learn-mcp-step-17-events`, `-events-dlq` |
| Workflow | `learn-mcp-step-17-sales-report` |
| D1 (sign-in) | `learn-mcp-step-17-auth` |
| KV | `learn-mcp-step-17-tenant` |
| Neon | branch `step-17` in the new project `learn-mcp-17-20` (shared tier) and in the new project `stockroom-enterprise-17-20` (dedicated tier), migrations 0001 to 0014 |
| Hyperdrive | `learn-mcp-step-17` and `learn-mcp-step-17-enterprise` (caching off) |
| Observability | Workers Logs and traces on, sampling 100 percent |

## Users and data

- User 1 `<claude-user-email>`: shared tier, used in Claude. Signed up and seeded 2026-12-09: 141 orders, 15 policy passages embedded (bge-m3), checked in Neon.
- User 2 `<chatgpt-user-email>`, "Arman Businesses's company": dedicated tier, used in ChatGPT. Signed up and seeded 2026-12-09: moved to the dedicated database with 141 orders, 15 policy passages embedded, checked in Neon.
- Eval user `eval-bot@stockroom-evals.example`: test-only, created by `npm run evals` on its first run; its password is generated into the git-ignored `.env`.

Seeding, after both have signed up. Run in `step-17-testing-and-observability` with `../.env.account2` loaded:

1. `npm run db:seed -- <claude-user-email> --production`
2. `npm run db:make-dedicated -- <chatgpt-user-email> "Arman Businesses's company" --production`
3. `npm run embed -- --production`

## Results

**Evals without Claude API credits.** This fork has no Claude API key, so, as the checklist allows and as in the Quratulain Zero-Cost AI Workflow, a complete manual pass replaces the automated run: all 30 prompts in both Claude and ChatGPT, with first-pass and final results in `evals/RESULTS.md`. The `npm run evals` script is still written, and `test/evals-contract.test.ts` checks the eval set against the real tools in CI for free.


**Manual eval pass** (details, evidence and changes in `evals/RESULTS.md`), matched from each company's audit log:

| Client | First pass | Final |
| --- | --- | --- |
| Claude (user 1, shared tier) | 26/30 | 30/30 |
| ChatGPT (user 2, dedicated tier) | 26/30 | 30/30 |

The misses led to six description changes (one commit, tested and deployed): `get_sales_summary` says what it can't do, the four destructive tools no longer ask for a chat confirmation on top of the server's, `get_company_settings` and `list_orders` say not to reuse an earlier answer, and `describe_schema` says always call it. M12's made-up report ID was replaced in the rerun by each company's real report, which both clients then approved and published.

**Observability:** Workers Logs and traces arrive in the dashboard; the custom spans were also checked through the Workers observability API.

**Screenshots:**

- `claude.png`: **CI passing**, the step-17 workflow run #1 on commit `02dad23`, status Success (the run after the flaky-test fix, `5d2c26c`, also passed).
- `claude-2.png` to `claude-4.png`: **the eval results**, the manual-pass table from `evals/RESULTS.md` with all four columns (first and final, Claude and ChatGPT).
- `claude-5.png` and `claude-6.png`: **a trace of a tool call from Claude**, trace `387ea6e2…`: Claude's `approve_report` (the M12 rerun, 11:50:54 UTC). Under `POST /mcp`: the D1 role check, `mcp.tool approve_report` (977 ms), and inside it the rate-limit Durable Object, `neon.transaction` (520 ms), `workflow.sendEvent` (77 ms) and two more `neon.transaction` spans. One call followed through D1, the Durable Object, Neon and the Workflow.
- `chatgpt.png`: **ChatGPT** calling step 17's `list_orders` as user 2 (Arman, dedicated tier): 141 orders, the orders widget. The audit log of Arman's company has this call at 10:45:55 UTC.

## Defence video

Not needed: step 17 is not a milestone (the milestones are steps 4, 8, 10, 15, 18 and 21).

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 360 tests in the Workers runtime, including the cross-tenant suite
npm run check:architecture                      # the ARCHITECTURE.md rules (CI runs it too)
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3
npm run evals                                   # the tool-choice eval set (needs an API key; the manual pass is in NOTES)

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-17-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8803/mcp (widgets and skills are rebuilt first)

set -a; . ../.env.account2; set +a              # this fork's Cloudflare account 2 (token never committed)
npm run db:migrate:all -- --production          # Neon migrations on every tenant database, as the owner role
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run db:seed-event-target -- <email> --production# makes the step 15 threshold event easy to trigger
npm run db:seed-injection -- <email> --production# plants one prompt-injection attempt to test against
npm run deploy                                  # learn-mcp-step-17 on Cloudflare
```

This fork keeps no Neon dev branches from step 10 on (Neon's free plan allows 10 branches), so local work runs against the Docker test database through `npm test`; `npm run dev` needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env` pointed at a branch you can write to.

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Scopes on protocol methods (A).** `tasks/get` now needs `stockroom:read`; `tasks/update` and `tasks/cancel` need `stockroom:write` and are rate-limited and written to the audit log; listing or reading the company's skills needs `stockroom:read`. Before, these ran with any token. Test: `security.test.ts`, every token kind x every method.
- **Import batches can't be lost (B).** The producer and the queue consumer now share one limit (500 characters per field, 20 columns). A bad row fails alone with a clear reason, and a batch the consumer can't read marks its rows failed instead of being dropped, so an import never stays "running" forever. Tests: `imports.test.ts` (501-character field, 30 columns, unreadable batch).
- **Authority at run time (C).** Membership is re-checked before each imported row and before each webhook send, so a user removed mid-run has the rest refused; a demoted member can still import, since members may create orders. Tests: `imports.test.ts` and `events.test.ts`.
- **`submit_draft` can't create two orders (D).** The order reference is fixed in the draft before the database commit, so a retry after a crash between the commit and the Durable Object cleanup returns the same order. Tests: `user-state.test.ts` (crash after the commit, concurrent retries, a changed draft).
- **Cancellation is the database's decision (E).** Save and cancel take the same advisory lock, so a report is never both cancelled and saved; a cancelled run reads and saves nothing more, and a failed Workflow `terminate()` is logged instead of ignored. Tests: `tasks.test.ts` (4 race cases).
- **Reports total customers by ID (F).** Two customers with the same name stay separate, and a renamed customer is counted once. Tests: `reports.test.ts`.
- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, the architecture check passes, and **359 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## KV limit fix (2026-12-12)

On 2026-12-12 this account ran out of the free plan's 1,000 KV writes a day (`KV put() limit exceeded for the day.` in the Worker's logs). It was found on step 15, where Claude signed in but could not finish connecting; this step had the same code.

- **Why the limit ran out.** The event relay ran every minute and read each company's placement, which was cached for only 60 seconds, so almost every run wrote to KV again. Steps 15 to 19 do this on the same account.
- **Why that broke the server.** The failed cache write threw, although the answer had already been read from the database.
- **The fix,** the same as step 18's: KV writes are best effort (`src/cache.ts`), so a failed write is logged without the company ID and the request goes on. The placement is now cached for five minutes instead of 60 seconds, which means fewer writes.
- **If the limit runs out again,** the server reads the placement from the database on a cache miss, which is slower but correct. The relay, which used up the writes, now runs every six hours instead of every minute (next section).
- **Test:** `cache.test.ts` makes every KV write fail. Before the fix it failed with the same error as the live server; now the tools answer from the database.
- **Live:** deployed on 2026-12-12 (version `aeac8938`). The live `/mcp` answers 401 without a token and serves its protected-resource metadata, and the Worker's logs show no exception since. No signed-in call has been made on this version yet.

## Neon compute hours fix (2026-12-12)

A check of every live step before tagging asked Neon how long each database had been awake (`pg_postmaster_start_time()`). The databases behind steps 14 to 20 had been up for 18 to 70 hours without a break; those of the other steps were asleep until the check woke them.

- **Why.** The event relay ran every minute and reads Neon for every company. A Neon database goes to sleep after five idle minutes, so it never did.
- **Why it matters.** Neon's free plan gives each project [100 compute hours a month](https://neon.com/docs/introduction/plans) and suspends the project's databases when they run out. One database awake all day at the smallest size uses 6 of them. Steps 17 to 20 share a project with four such databases, so it would have stopped after about four days.
- **The fix.** The relay runs every six hours (`triggers` in `wrangler.jsonc`). Only the schedule changed, not the code. Orders and reports still announce their events at once through the queue; the relay only re-sends an event whose queue message was lost, which can now take up to six hours instead of a minute. On a paid plan it should go back to every minute.
- **Live:** set on 2026-12-12 (19:05 UTC) with `wrangler triggers deploy`, which changes the schedule without a new Worker version, and read back from Cloudflare. Twelve minutes later this step's databases had gone to sleep, for the first time since they were in use.

## Practice
1 B, 2 C, 3 B, 4 D, 5 A, 6 D, 7 C, 8 A, 9 B, 10 D
## Reflection

- What I learned: I learned to separate tests of server behavior from evals of model tool choice, and to keep the eval environment from influencing the result.
- What was hard and how I got past it: I did not have API credits for the automated eval. Adding a Claude Code runner with only the Stockroom server, its built-in tools disabled and action calls unapproved made tool-choice checks possible through my existing plan without executing those actions.
- What I will learn next on my own: I want to improve multi-turn eval cases so they include the context a real user would have, while keeping failures visible.
