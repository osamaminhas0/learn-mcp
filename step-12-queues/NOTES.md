# Step 12 notes: Background bulk imports with Queues

**Live MCP URL:** https://learn-mcp-step-12.osama-minhas333.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png), [chatgpt-4.png](screenshots/chatgpt-4.png), [chatgpt-5.png](screenshots/chatgpt-5.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

- **`bulk_import_orders`** takes a CSV of orders as text (header `customer_email,order_date,product,quantity`, at most 500 rows and 50,000 characters). It checks the header and the limits, records the import in Neon, splits the rows into batches of 50, sends one queue message per batch with `sendBatch`, and answers at once with the `import_id`. It never creates orders itself, so the tool call stays fast however big the file is.
- **The queue consumer** (`src/imports.ts`, wired in `src/index.ts`) runs in the same Worker that serves `/mcp`. For each message it re-checks the user and company, then saves each row as an order with the same `createOrder` as `create_order`. A bad row (unknown customer, unknown product, wrong date, quantity 0, missing column) is recorded as `failed` with a clear reason and doesn't stop the other rows.
- **`get_import_status`** (read-only) gives the state (`running`, `finished` or `stopped`), the counts (done, failed, refused, waiting), the first 10 failed rows and the 5 most common reasons, so the model can tell the user what to fix.
- **A dead-letter queue.** A message that keeps failing goes to the DLQ after 3 retries, and the DLQ consumer marks its rows as failed so the import can still finish.
- **Migration `0010_order_imports.sql`:** tables `imports` and `import_rows` with `org_id`, row-level security forced, and the connector role limited to SELECT and INSERT.

## Queue settings, and why

| Setting | Value | Why |
| --- | --- | --- |
| `max_batch_size` | 5 | Each message already holds up to 50 rows, so 5 messages are up to 250 orders in one consumer run, well inside the CPU and time limits. |
| `max_batch_timeout` | 2 s | A small import starts within 2 seconds instead of waiting for a full batch. |
| `max_retries` | 3 | A database blip gets a few more tries; a message that fails 3 times is a real problem and goes to the DLQ. |
| `retry_delay` | 10 s | Gives a short outage time to pass before the retry. |
| `dead_letter_queue` | `learn-mcp-step-12-order-imports-dlq` | Failed messages are kept and recorded instead of lost. |

**Which errors retry and which don't.** A bad row is the user's data, so retrying can't fix it: it is recorded as `failed` and the message is acknowledged. A malformed message, or one whose import doesn't belong to the company and user in its envelope, is acknowledged and dropped. Only an unexpected error (for example, the database being unreachable) makes the message retry.

## Idempotency (delivery is at least once)

A queue can deliver the same message twice. Each row is saved under the key `(org_id, import_id, row_number)`, and the order and its row record are written together in one savepoint. A repeated message skips the rows already recorded, so no row ever creates two orders. Tested by delivering the same message twice and by failing halfway and retrying.

## Authority at run time

The import runs after the tool call has returned, and the user may have been removed in between. So the consumer re-reads the user's membership in D1 for every message. If the user is gone, the remaining rows are recorded as `refused` and the import shows `stopped`. Tested by removing the user between two batches.

## Tests (179 passing when built; 193 after the 2026-12-10 audit fixes, run again 2026-12-11)
`test/imports.test.ts` (new): the CSV checks (header, row and size limits, quotes); the consumer with good and bad rows; the same message twice; a failure and retry with no duplicate orders; junk messages; the user removed mid-import; a forged envelope for another company; the DLQ consumer; an end-to-end import through the real local queue; and another company's import ID returning "not found". The data matrix has rows for both new tools. CI is in `.github/workflows/step-12.yml`.

## Resources

| Resource | Name |
| --- | --- |
| Worker | `learn-mcp-step-12` |
| Queue | `learn-mcp-step-12-order-imports` (producer binding `ORDER_IMPORTS`, consumer in the same Worker) |
| Dead-letter queue | `learn-mcp-step-12-order-imports-dlq` (consumer in the same Worker) |
| D1 (sign-in) | `learn-mcp-step-12-auth` |
| KV | `learn-mcp-step-12-tenant-kv` |
| Neon, shared | project `learn-mcp`, branch `step-11` (shared with step 11) |
| Neon, dedicated | project `stockroom-enterprise`, branch `step-10` (shared with steps 10 and 11) |
| Hyperdrive | `learn-mcp-step-11` (shared tier) and `learn-mcp-step-10-enterprise` (dedicated tier), both caching off |
| Durable Object | `UserState` from step 11 (drafts and rate limit) |

**Free-plan limit:** the account has 10 of 10 Hyperdrive configs, so with my approval step 12 reuses step 11's shared config and step 10's enterprise config, with their Neon branches. The step 12 migration only adds two new tables, so steps 10 and 11 keep working (their migration runs still say "up to date"), and each step has its own D1, so company IDs never overlap.

**Where to see the queue:** Cloudflare dashboard, then **Storage & Databases**, then **Queues**. Open `learn-mcp-step-12-order-imports` to see messages sent, delivered and retried, and the consumer. Messages that ended in the DLQ show under `learn-mcp-step-12-order-imports-dlq`. The consumer's runs show in the Worker's **Logs**.

**Later, for big files:** a CSV passed as tool text is fine up to 50,000 characters. For larger files the next step would be a pre-signed upload to R2 under an `org:<orgId>:imports/...` key, with the tool taking only that key.

## Trying it in Claude and ChatGPT

Connect `https://learn-mcp-step-12.osama-minhas333.workers.dev/mcp`, sign up, and seed your company. `sample-orders.csv` in this folder has 8 good rows and 5 bad ones (unknown customer, unknown product, wrong date format, quantity 0, missing column).

1. Paste the CSV and say: "Import these orders in the background."
2. "What's the status of that import?" After a few seconds: 8 done and 5 failed, with the reasons.
3. "Show my latest orders." The 8 imported orders are there.

## Users and data (seeded 2026-12-09)

- User 1 `<claude-user-email>`, "Osama Minhas's company": shared tier, 141 sample orders, policies and products embedded. Used in Claude.
- User 2 `<chatgpt-user-email>`, "Arman Businesses's company": dedicated tier (`HYPERDRIVE_ENTERPRISE`), 141 sample orders, policies and products embedded. Used in ChatGPT.

## Results

- Claude: _(to fill after screenshots)_
- ChatGPT: _(to fill after screenshots)_

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 193 tests in the Workers runtime, including the cross-tenant suite
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-12-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8798/mcp (widgets and skills are rebuilt first)

npm run db:migrate:all -- --production          # Neon migrations on every tenant database, as the owner role
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run deploy                                  # learn-mcp-step-12 on Cloudflare
```

This fork keeps no Neon dev branches from step 10 on (Neon's free plan allows 10 branches), so local work runs against the Docker test database through `npm test`; `npm run dev` needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env` pointed at a branch you can write to.

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Import batches can't be lost (B).** The producer and the queue consumer now share one limit (500 characters per field, 20 columns). A bad row fails alone with a clear reason, and a batch the consumer can't read marks its rows failed instead of being dropped, so an import never stays "running" forever. Tests: `imports.test.ts` (501-character field, 30 columns, unreadable batch).
- **Authority at run time (C).** Membership is re-checked before each imported row, so a user removed mid-run has the rest refused; a demoted member can still import, since members may create orders. Tests: `imports.test.ts`.
- **`submit_draft` can't create two orders (D).** The order reference is fixed in the draft before the database commit, so a retry after a crash between the commit and the Durable Object cleanup returns the same order. Tests: `user-state.test.ts` (crash after the commit, concurrent retries, a changed draft).
- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, and **193 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## Practice

1 B, 2 D, 3 A, 4 C, 5 D, 6 B, 7 A, 8 C, 9 D, 10 A
## Reflection

What I learned: I learned that a queue import needs a final outcome for every row, including invalid data, duplicate messages and users who lose access.
What was hard and how I got past it: Different producer and consumer limits could leave an import running forever. Sharing those limits and recording unreadable batches as failed fixed that gap; checking membership before each row also stops later writes after removal.
What I will learn next on my own: I want to reproduce interrupted imports and dead-letter handling myself, then check the final counts and confirm that no order was duplicated.
