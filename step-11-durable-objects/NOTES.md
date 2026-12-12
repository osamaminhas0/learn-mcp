# Step 11 notes: Per-user state with Durable Objects

**Live MCP URL:** https://learn-mcp-step-11.osama-minhas333.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png), [claude-3.png](screenshots/claude-3.png), [claude-4.png](screenshots/claude-4.png), [claude-5.png](screenshots/claude-5.png), [claude-6.png](screenshots/claude-6.png), [claude-7.png](screenshots/claude-7.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

- **`UserState` Durable Object** (`src/user-state.ts`), one per signed-in user per company, named `org:<orgId>:user:<userId>` with the step 7 `tenantObjectName` helper. It uses the SQLite storage backend (`new_sqlite_classes`, the one the free plan allows), is bound as `USER_STATE` in the same Worker that serves `/mcp`, and is exported from `src/index.ts`.
- **Draft order tools:**
  - `add_to_draft` adds a line or sets the customer. The same product adds to its quantity. The customer is checked against the company's own customers right away.
  - `view_draft` is read-only.
  - `clear_draft` is destructive and idempotent.
  - `submit_draft` validates the draft, creates the order in Neon with the same `createOrder` as `create_order`, and clears the draft **only after** the order is saved. If the save fails, the draft is kept. A submit lock in the object means two simultaneous submits place the order once.
- **Rate limit:** at most 20 write-tool calls per user per minute, as a sliding window kept in `UserState`. It is checked in the server's single tool wrapper for every tool whose `readOnlyHint` isn't true, so all 11 write tools are covered, including future ones. When the limit is reached the tool returns a recoverable error, "Rate limit reached ... Nothing was done. Wait N seconds, then call <tool> again", with `retryAfterSeconds` in `_meta`. Read-only tools are not limited.
- **Alarm:** each draft change sets the alarm to 24 hours later. When it fires, a draft untouched for 24 hours is deleted, and a draft touched since then gets the alarm set again for its new deadline.

## Why a Durable Object, and not McpAgent

The `/mcp` handler is still stateless: `createMcpHandler` builds a fresh server per request. The old `McpAgent` pattern made one Durable Object per MCP session and kept the whole server inside it, so state was tied to one connection. Here the state is keyed by **who** the user is: it survives reconnecting, a new chat or another client (start a draft in Claude, view it in ChatGPT as the same user), and the server itself still keeps nothing in memory between requests.

**When no requests arrive,** the object is evicted from memory after a short idle time. Its storage stays on disk, and it costs nothing while idle. The alarm wakes it on schedule to clean up, and the next request recreates it with the same storage.

**Why the name never comes from input:** a name built from tool input would let a caller pick another user's or another company's object. Built from the verified token's company and user, it can only be your own.

## Tests (166 passing when built; 174 after the 2026-12-10 audit fixes, run again 2026-12-11)
`test/user-state.test.ts` (new, 11 tests):
- The same user ID in two companies gets two objects, with no shared draft.
- 30 truly simultaneous `hit()` calls on one object let exactly 20 through, because the object runs one request at a time.
- The sliding window: after 20 calls the next one waits 30 s, and a call after the minute passes is allowed again.
- The alarm clears a stale draft, and keeps a fresh one while setting the alarm again.
- A draft built over several calls merges the same product.
- A failed submit keeps the draft; a good one saves exactly one order and then clears it.
- Two simultaneous submits create one order.
- Another user's draft is separate.
- Through the tools: 25 simultaneous `add_to_draft` calls give 20 successes and 5 rate-limit errors with a retry time. `view_draft` still works, and `update_company_settings` is limited too.

The data matrix has rows for the four new tools. In the first run it caught `add_to_draft` echoing another company's customer email back, which is why the customer is now checked when it is added. CI is in `.github/workflows/step-11.yml`.

## Resources

| Resource | Name |
| --- | --- |
| Worker | `learn-mcp-step-11` |
| Durable Object | class `UserState`, binding `USER_STATE` (SQLite storage) |
| D1 (sign-in) | `learn-mcp-step-11-auth` |
| KV | `learn-mcp-step-11-tenant-kv` |
| Neon, shared | project `learn-mcp`, branch `step-11` |
| Neon, dedicated | project `stockroom-enterprise`, branch `step-10` (shared with step 10, see below) |
| Hyperdrive | `learn-mcp-step-11` (shared tier, caching off); `learn-mcp-step-10-enterprise` (dedicated tier, shared with step 10) |

**Free-plan limit:** Cloudflare's Workers Free plan allows 10 Hyperdrive configs per account, and steps 6 to 11 use all 10. So, with my approval, step 11's dedicated tier reuses step 10's enterprise config and branch. Step 11 adds no database migration, so step 10 is unaffected, and each step has its own D1, so company IDs never overlap. A Neon branch `step-11` was also created in `stockroom-enterprise` before the limit was found; it is unused.

**Where to see the object:** Cloudflare dashboard, then **Storage & Databases**, then **Durable Objects**, then `learn-mcp-step-11_UserState`. It lists the objects and their storage. Requests and alarms show in the Worker's **Metrics** and **Logs** (each tool call is logged with outcome `rate_limited` when refused).

## Trying it in Claude and ChatGPT

Connect `https://learn-mcp-step-11.osama-minhas333.workers.dev/mcp`, sign up, and seed your company.

1. "Start a draft order for Hassan Stores." Then "Add 3 Basmati Rice 5kg." Then "Also 2 Cooking Oil" (use names from the catalog). Then "What's in my draft?"
2. "Submit the draft." The reply gives the order reference.
3. Rate limit: "Add 1 Basmati Rice 5kg to my draft 25 times, one call each." Some clients run the calls one after another, so ask for enough calls to pass 20 within a minute. You should see "Rate limit reached ... Wait N seconds".

## Users and data (seeded 2026-12-09)

- User 1 `<claude-user-email>`, "Osama Minhas's company": shared tier, 141 sample orders, policies and products embedded. Used in Claude.
- User 2 `<chatgpt-user-email>`, "Arman Businesses's company": dedicated tier (`HYPERDRIVE_ENTERPRISE`), 141 sample orders, policies and products embedded. Used in ChatGPT.

## Results

- Claude (user 1, "Osama Minhas's company"), `claude.png` to `claude-4.png`:
  - Claude called `view_draft`, then `add_to_draft` twice (3 Basmati Rice 5kg, 2 Cooking Oil 5L). It then used `answer_business_question`, `list_orders` and `get_sales_summary` to look for Hassan Stores' email. Its answer: the draft holds both lines, "Customer: none yet".
  - `add_to_draft` takes a customer's email, and no tool showed Hassan Stores' email, so Claude asked for it instead of guessing. It also said the draft is deleted after 24 hours without changes, and that it would wait for a yes before submitting.
  - **Submit, after the name fix** (`claude-5.png` to `claude-7.png`, same chat, the draft still there hours later): "It's for Hassan Stores. Set the customer, show me the draft, then submit it."
    - Claude viewed the draft and set the customer by name ("Draft order: Hassan Stores (hassan.stores@example.pk)").
    - It showed 3 × Basmati Rice 5kg and 2 × Cooking Oil 5L, estimated at PKR 15,170, then called `submit_draft`.
    - The order **SO-20261208-FWS7BN** was saved and the draft cleared.
  - **Known limitation Claude spotted:** the order date is the server's UTC date (2026-12-08), while it was already the 9th in Karachi. A per-company time zone setting would fix this; it is noted for a later step rather than changed here.
- **Fix after these screenshots (2026-12-09):** Claude couldn't set the customer, because `add_to_draft` took only an email and no tool shows customers' emails. `add_to_draft` now takes `customer` as a name or an email:
  - an exact name first ("Hassan Stores");
  - else part of a name when only one customer fits;
  - when several fit, it names them (all from the caller's own company) and changes nothing.

  Another company's customer, by name or email, gets the same "not found" as an unknown one (data matrix). Tests: 167 passing. The same fix is in step 12.
- **Second finding, from ChatGPT (`chatgpt-2.png`, `chatgpt-3.png`):** asked "It's for Hassan Stores. Set the customer, show me the draft, then submit it", ChatGPT opened the order form widget, which prefilled "Hassan Stores (Karachi)", and found the customer's email. But `add_to_draft` refused the customer-only update, so ChatGPT stopped without submitting. The cause: ChatGPT still had the old schema cached and sent `customer_email`, which the new version didn't accept. Hosts cache tool lists, so renaming a field breaks clients until they refresh. `customer_email` is now accepted again as an alias of `customer`, tested and deployed. Lesson: never rename a tool's input field without keeping the old name working.
- ChatGPT (user 2, "Arman Businesses's company", dedicated tier), `chatgpt.png`:
  - "What's in my draft?" answered empty: no customer, no products. User 1's draft is not visible to user 2, because each user has their own Durable Object.
  - "Add 1 Basmati Rice 5kg to my draft 25 times, one call each": 20 calls succeeded and 5 were blocked by the limit of 20 changes a minute. The draft then held Basmati Rice 5kg × 20, and ChatGPT said to continue after 32 seconds, using the `retryAfterSeconds` the server returned.

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 174 tests in the Workers runtime, including the cross-tenant suite
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-11-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8797/mcp (widgets and skills are rebuilt first)

npm run db:migrate:all -- --production          # Neon migrations on every tenant database, as the owner role
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run deploy                                  # learn-mcp-step-11 on Cloudflare
```

This fork keeps no Neon dev branches from step 10 on (Neon's free plan allows 10 branches), so local work runs against the Docker test database through `npm test`; `npm run dev` needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env` pointed at a branch you can write to.

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **`submit_draft` can't create two orders (D).** The order reference is fixed in the draft before the database commit, so a retry after a crash between the commit and the Durable Object cleanup returns the same order. Tests: `user-state.test.ts` (crash after the commit, concurrent retries, a changed draft).
- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, and **174 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## Practice

1 A, 2 D, 3 B, 4 C, 5 B, 6 D, 7 A, 8 B, 9 C, 10 C

## Reflection

What I learned: I learned that keeping a draft is only half the problem; submitting it must also be safe when the database and Durable Object finish at different times.
What was hard and how I got past it: A crash after saving the order but before clearing the draft could create a duplicate on retry. Keeping the same order reference before the commit, with crash and concurrent-retry tests, made retries return the existing order.
What I will learn next on my own: I want to reproduce those failure cases myself and understand what happens if the draft changes before a retry.
