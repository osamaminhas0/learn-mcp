# Audit remediation, steps 5 to 19 (2026-12-10)

> **Update 2026-12-11:** these fixes are in every tag from `step-NN-done-v2` on. The tags to grade are listed in [GRADING-INDEX.md](GRADING-INDEX.md).

Fixes for the independent audit of steps 1 to 19. Committed, pushed and redeployed on 2026-12-10 (steps 5 to 20, staging too for 18 to 20); not tagged. No Neon migration is needed. No bootcamp README, `AGENTS.md` or `SUBMITTING.md` was touched. Each step's `NOTES.md` gained an "Audit remediation" section; its Results, Practice and Reflection were not changed by Claude.

## Verification matrix

| Finding | What was wrong | Affected steps | Regression tests (step 19 names; same in each affected step) | Before | After |
| --- | --- | --- | --- | --- | --- |
| A. Scopes outside the tool wrapper | `tasks/get`, `tasks/update`, `tasks/cancel`, `skills/list`, `skills/get` and `resources/read` of the company skill ran without a scope check | 16 to 19 (scopes start at 16) | `security.test.ts` › "protocol methods outside the tool wrapper: every token kind x every method" (5 tests: no scopes, read-only, write-only, skills/resources, audit rows) | write method with a read-only token cancelled the task | refused with `insufficient_scope`, task and data untouched; write methods rate-limited and audited (`tasks_update`, `tasks_cancel`) |
| B. Producer/consumer CSV mismatch | producer accepted a 501-character field and any column count; consumer schema rejected the message and acked it, so the import stayed "running" | 12 to 19 | `imports.test.ts` › producer messages always accepted; 501-character field; too many columns; unreadable batch salvaged | whole batch lost silently | only the bad row fails, with a clear reason; neighbours import; import finishes with correct counts |
| C. Authority at run time | imports checked membership once per batch; events checked once per fan-out | imports 12 to 19, events 15 to 19 | `imports.test.ts` › removed after first row; demotion does not stop an import. `events.test.ts` › removed mid-fan-out | rows and webhooks still processed after removal | re-checked before each row and each send; demoted member (still allowed to import) continues |
| D. Draft submit idempotency | a crash after the Neon commit but before the Durable Object cleanup let a retry create a second order | 11 to 19 | `user-state.test.ts` › "draft submission across a crash after the commit" (3 tests) | 2 orders (reproduced) | exactly 1 order; the retry returns it; a changed draft gets a new reference |
| E. Cancellation authority | Workflow `terminate()` failure was swallowed and a save could land after a cancel (or a cancel after a save) | 14 to 19 | `tasks.test.ts` › "cancellation is the database's decision, whatever the Workflow does" (4 tests) | report could be both cancelled and saved | the database decides under an advisory lock: exactly one wins; a cancelled run reads and saves nothing; terminate failure is logged |
| F. Report aggregation | report summed customers by name | 13 to 19 | `reports.test.ts` › "buildSummary keeps customers apart by their ID" (3 tests) | two "Ali Traders" merged into one | separate totals per customer ID; a renamed customer counted once under the newest name |
| F2. Same bug in the live questions | `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped by name; only emails are unique | `sales.ts` 5 to 19, `orders.ts` 6 to 19 | `sales.test.ts` › "customer questions keep customers apart by their ID, not their name" (4 tests; 3 in step 5, which has no `get_sales_summary`) | two customers called Asim merged: 3 orders, 430; the Asim who stopped ordering vanished from `inactive_customers` | one row per customer (grouped by `customer_id`, ID as the final tie-break); products and categories still group by name because their names are unique per company |

## Files changed

| File | Steps | Why |
| --- | --- | --- |
| `src/scopes.ts` (new) | 16 to 19 | one `requireScope` for protocol methods |
| `src/tasks.ts` | 14 to 19 | A (16 to 19): scope, rate limit, audit on Tasks methods. E: cancel decided by the DB, terminate failure logged |
| `src/skills.ts` | 16 to 19 | A: read scope before listing or reading company skills |
| `src/imports.ts` | 12 to 19 | B: one field/column limit for producer and consumer, bad rows marked, unreadable batches salvaged. C: role re-checked before each row |
| `src/events.ts` | 15 to 19 | C: membership re-checked before each webhook send |
| `src/user-state.ts`, `src/orders.ts`, `src/submit-draft.ts` (new), `src/server.ts` | 11 to 19 | D: order reference fixed before the commit and reused on retry |
| `src/reports.ts`, `src/report-workflow.ts` | 13 to 19 (workflow 14 to 19) | E: advisory lock in save and cancel. F: customer ID as the key |
| `src/sales.ts` | 5 to 19 | F2: three customer questions grouped by customer ID |
| `src/orders.ts` (`GROUP_SQL`) | 6 to 19 | F2: `get_sales_summary` customer groups by customer ID |
| `test/*.test.ts` | as above | regression tests listed in the matrix |

## Test results

Run on 2026-12-10 against the local Docker Postgres. Widgets and skills were rebuilt by each `npm test` (its `pretest` script).

| Step | Typecheck | Architecture check | Tests |
| --- | --- | --- | --- |
| 5 | pass | n/a | 38 / 38 |
| 6 | pass | n/a | 81 / 81 |
| 7 | pass | n/a | 120 / 120 |
| 8 | pass | n/a | 136 / 136 |
| 9 | pass | n/a | 145 / 145 |
| 10 | pass | n/a | 155 / 155 |
| 11 | pass | n/a | 174 / 174 |
| 12 | pass | n/a | 193 / 193 |
| 13 | pass | n/a | 210 / 210 |
| 14 | pass | n/a | 230 / 230 |
| 15 | pass | n/a | 257 / 257 |
| 16 | pass | n/a | 309 / 309 |
| 17 | pass | R1 to R7 pass | 359 / 359 |
| 18 | pass | R1 to R7 pass | 362 / 362 |
| 19 | pass | R1 to R7 pass | 395 / 395 |

Note on timing: one existing test ("is idempotent: the same message delivered twice, even at once") sends 10 rows three times, two deliveries at once. With the per-row membership check (finding C) it does 30 D1 reads instead of 3, inside the import transaction. Under full-suite load it took 5,004 to 5,006 ms in steps 13 and 14, against the 5,000 ms default, and passed when run alone. Its timeout is now 20 s in steps 12 to 20, with a comment giving the reason; its assertions are unchanged.

## Tags to add after you commit

Published `step-NN-done` tags stay where they are. After committing, add new tags on the new commit: `step-05-done-v2` to `step-19-done-v2` (fifteen tags). Steps 1 to 4 are unchanged and need none.

## Deploy order (done 2026-12-10, approved by you)

No migrations. Each step is its own Worker, so the order only matters for risk:

1. Step 19 first (account 2), then check in Claude that the dashboard, `submit_draft` and a report still work.
2. Steps 18, 17, 16, 15, 14 (account 2: load `.env.account2` first).
3. Steps 13 down to 5 (account 1).
4. Each with `npm run deploy` in its folder. If a step misbehaves, `npx wrangler rollback` in that folder restores its previous version.

## Step 20

Step 20 was copied from step 19, so it had the same bugs. All the fixes and their tests were merged into it, keeping step 20's plan checks: in imports, the plan is checked once per message and membership before each row; in reports, the plan checks before reading and before saving run first, then the save is refused if the report was cancelled. Typecheck, architecture check and 417 tests pass (391 before). Tag: `step-20-done` when you're ready (it isn't tagged yet).

## Not fixed (needs your decision)

- Two rows can now show the same name and city (two real customers). The rows don't carry an email or ID to tell them apart; adding one would change the tools' output shape.
- `compare_designs` › `revenue_by_customer` still groups the normalized side by name on purpose, to compare like for like with the flat sheet, which has no customer ID.
- `SECURITY.md` and `TENANCY.md` in steps 16 to 19 do not yet describe the new checks.
- Events extension methods check the read scope but are not rate-limited or audited (subscribing only receives company data).

## Rollback

Code only, no database change to undo. Undo the fixes with `git revert <commit>` (in GitHub Desktop: History, right-click the commit, Revert changes in commit). After a deploy, `npx wrangler rollback` in a step folder restores that Worker's previous version.
