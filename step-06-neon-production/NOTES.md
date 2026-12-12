# Step 06 notes: Production data tools on Neon

**Live MCP URL:** https://learn-mcp-step-06.osama-minhas333.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png), [claude-3.png](screenshots/claude-3.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png) |

What each screenshot proves is under "Deployed and tested (8 Dec 2026)" below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

The step 5 sales server, made ready for paying customers. It deploys as its own Worker (`learn-mcp-step-06`) with its own D1 sign-in database (`learn-mcp-step-06-auth`), its own Neon branches and its own Hyperdrive config.

- **Hyperdrive in front of Neon.** The Worker has no connection string of its own. It reaches the production branch only through the `HYPERDRIVE` binding (config `learn-mcp-step-06`), as the `app_connector` role, with **query caching off**.
- **Two Neon branches.** `step-06` is production (Hyperdrive points at it). `step-06-dev` is its child, and `npm run dev` uses it.
- **Two roles.**
  - **Owner:** `neondb_owner` runs migrations and seeds, from my machine only.
  - **Connector:** `app_connector` is made in migration `0005`, not in the console, so it has no `BYPASSRLS`. It can read the business tables and insert orders and order lines. It can't update, delete, truncate or change the schema.
- **One door to the database.** `forTenant(orgId, fn)` in `src/db.ts`:
  - opens a transaction (`BEGIN READ ONLY` for read tools)
  - sets the company with `set_config('app.tenant_id', $1, true)`
  - runs the tool's queries, commits, and closes the connection

  Every tool uses it.
- **Three new tools:**
  - `list_orders`: filters, keyset cursor pagination and a "matching" summary.
  - `get_sales_summary`: totals by month, product or customer, plus a grand total.
  - `create_order`: validated input. The order and its lines are saved in one transaction, at the current list price.
- **Row-level security** (migration `0006`) is enabled and forced on all ten tables that hold company rows: the five business tables and the five staging tables. Each table has one policy for every role, with the same `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)`.

## Where the secrets live

| File | Holds | Who reads it |
| --- | --- | --- |
| `.dev.vars` (git-ignored) | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | the Worker in `npm run dev` |
| `.env` (git-ignored) | the owner's connection strings for both branches, and the connector's string for the dev branch | `npm run db:*` scripts, and Wrangler for the local `HYPERDRIVE` binding |
| Hyperdrive config | the connector's string for the production branch | Cloudflare only |

The owner's password is kept out of `.dev.vars` on purpose. Wrangler hands everything in `.dev.vars` to the Worker, and the Worker must never hold the owner's password. `wrangler dev` reports only `AUTH_DB`, `HYPERDRIVE`, `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET` as bindings.

## What pooling changes

A Worker can't keep a connection open between requests. Without Hyperdrive, every tool call opened a fresh TCP and TLS connection to Neon and logged in again, and many calls at once could use up Neon's connections. With Hyperdrive, the Worker still calls `new Client().connect()` per request. That connect is cheap because it goes to Hyperdrive, which keeps a small pool of real, already logged-in connections to Neon and lends one out per transaction.

Pooling is also why the company must be set **per transaction**. The next request may get the same pooled connection. `set_config(..., true)` ends with `COMMIT`, whereas a plain `SET` would still be there for the next caller (book lesson 19.9).

## Why query caching is off

Hyperdrive caches read results by the query's text and parameters. Two companies that run the same `list_orders` query get the same key, because the company lives in `app.tenant_id`, which the cache can't see. One company could then be served the other's cached rows, so the config was created with `--caching-disabled`. Hyperdrive also never clears cached reads after a write, so a fresh `create_order` could have been missing from the next list.

## Gaps outside row-level security (lesson 19.10), and what closes each

| Gap | What closes it | Checked by |
| --- | --- | --- |
| A role that skips the policies | `app_connector` made by SQL: no `BYPASSRLS`, not a superuser, in no other role | `test/roles.test.ts` |
| The owner skipping its own policies | `FORCE ROW LEVEL SECURITY` on every table | data matrix |
| `TRUNCATE` empties every company at once | revoked from both roles on every table | `test/roles.test.ts` |
| `SECURITY DEFINER` functions, views that aren't `security_invoker`, materialized views | none the connector can reach | `test/roles.test.ts` |
| "Not found" telling one company that another's row exists | the same message whether a customer or product is missing or belongs to another company | data matrix (`create_order` row) |
| A cache that can't see the company | Hyperdrive caching off | `wrangler hyperdrive get` shows `"caching": { "disabled": true }` |
| Rows in logs and errors | only the SQLSTATE code and constraint name are logged (`errorCode` in `src/db.ts`), never a message's detail | code review |

**On Neon the owner still skips the policies.** `neondb_owner` was created by Neon, so it has `BYPASSRLS` (checked: `rolbypassrls = true`), and `FORCE` doesn't apply to a role with `BYPASSRLS`. The seed script still sets the company in each transaction, so it would keep working with a stricter owner. The test database uses an owner without `BYPASSRLS`, so FORCE is really tested there.

## The data matrix, the query check and the three planted bugs

**Data matrix** (`test/data-matrix.test.ts`). It acts as company A against every table and every tool, and must find nothing of company B ("demo"). The tables are read from the catalog, so a new table with an `org_id` column joins the matrix by itself, and every tool in `tools/list` must have a row. For every table it checks:

- RLS is enabled and forced
- with no company set, the table shows nothing
- acting as A, no B rows are visible
- acting as A, writing a real B row is refused
- updates and deletes can't touch B's rows

For every tool it checks two things: A gets its own answer, and no B customer, email, product or order ref appears in any reply.

**Query check** (`test/query-check.test.ts`). It runs every query function as the Postgres superuser, which skips row-level security, so a query's own `org_id = $1` is the only thing keeping A and B apart.

I planted each bug, ran `npm test`, and then removed it:

| Planted bug | What happened | Caught by |
| --- | --- | --- |
| 1. `ALTER POLICY tenant_isolation ON orders WITH CHECK (true)` | `owner writing B's row into public.orders: expected 'duplicate key value violates unique c…' to match /row-level security/`. The policy no longer refused B's row, which got as far as the unique key. 1 failed, 76 passed. | **data matrix** |
| 2. `list_orders` running through a connection with no transaction and no company set (outside `forTenant`) | `expected { orders: 0, revenue: 0 } to deeply equal { orders: 3, revenue: 530 }`. The policy fails closed, so the tool returned nothing, even for its own company. 4 failed. | **data matrix** (and the `list_orders` tests) |
| 3. `slow_moving_products` with `WHERE p.org_id = $1` removed | The matrix **passed**: row-level security still hid B's products. The query check failed: `expected [ 'Cooking Oil 5L', …(11) ] to deeply equal []`, because as the superuser the query returned demo's products. 1 failed. | **query check only** |

So the matrix proves the database keeps companies apart, and the query check proves each query does too. Only the query check catches bug 3, because bug 3 is invisible until a second guard fails.

## How to run it

```powershell
npm run test:db                          # local Postgres for the tests (Docker, port 54329)
npm test                                 # 77 tests: tools, roles, data matrix, query check
npm run db:migrate                       # dev branch;  add -- --production for step-06
npm run db:connector-password            # new connector password on the dev branch, into .env
npm run db:seed -- you@example.com       # copy the demo sales into your company (dev branch)
npm run dev                              # http://localhost:8792, Hyperdrive binding -> step-06-dev
```

## Deployed and tested (8 Dec 2026)

- Deployed as `learn-mcp-step-06` with its own `BETTER_AUTH_SECRET`. Migrations `0005` and `0006` were applied to the production branch (`step-06`), and I seeded my company with `npm run db:seed -- <email> --production` (141 orders).
- **Paging in Claude** (`claude-2.png`, `claude-3.png`). `list_orders` with `limit: 3` returned the three newest orders plus a `nextCursor`. Passing the cursor back returned the next three, with no repeats. `matching` showed 141 orders worth PKR 4,337,000: only my company's, although the branch holds 282 orders (demo plus mine). In the screenshots, taken after the Claude order below, it shows 142 orders worth PKR 4,345,930, which is 141 orders plus that order's PKR 8,930.
- **Summary.** `get_sales_summary` by customer returned the top 5 (Lahore Mart first, PKR 715,460) and said there are 10 groups in all.
- **Creating an order in Claude** (`claude.png`). I asked for "2 Basmati Rice 5kg and 1 Cooking Oil 5L" for `orders@karachifoods.pk`. `create_order` saved **SO-20261208-26FJQN** for Karachi Foods, at the current list prices (2,690 and 3,550), total PKR 8,930. The prices came from the database, not from the chat.
- **Through Hyperdrive.** After the calls, `pg_stat_activity` on the production branch showed the server's connections as `usename = app_connector`, `application_name = Cloudflare Hyperdrive`. So the Worker reaches Neon only through Hyperdrive, as the least-privilege role.
- **One thing to watch.** The sample data runs to 28 Dec 2026, after today, so a new order dated today isn't the first row in `list_orders` (newest first). Filter by customer and date to find it.
- **ChatGPT** (`chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`), connected as a custom MCP server. "Show my 3 newest orders" then "Show the next 3": the first page was SO-1136, SO-1130, SO-1133 and the second page SO-1137, SO-1129, SO-1134, with no repeats, and `matching` again said 141 orders worth PKR 4,337,000. ChatGPT checked that `orders@karachifoods.pk` is Karachi Foods and that both products exist, asked me to confirm, then `create_order` saved **SO-20261208-47865E** dated 8 Dec 2026, with Basmati Rice 5kg at the list price of 2,690.

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, and **81 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## Practice

Practice: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 B

## Reflection

What I learned: I learned that company filters and row-level security protect different layers. A passing isolation test does not automatically mean the query itself is correct.
What was hard and how I got past it: Row-level security could hide a missing company filter. Testing the query functions separately with a test role that bypasses RLS exposed mistakes that the normal data tests could miss.
What I will learn next on my own: I want to understand connection pooling and transaction boundaries better, especially when a request fails halfway through.