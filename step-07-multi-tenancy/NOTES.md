# Step 07 notes: Multi-tenant MCP servers and databases

**Live MCP URL:** https://learn-mcp-step-07.osama-minhas333.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png), [claude-3.png](screenshots/claude-3.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png), [chatgpt-4.png](screenshots/chatgpt-4.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

The step 6 sales server, made multi-tenant by design. The full decision record, the list of company-data touch points and the test results are in [TENANCY.md](TENANCY.md).

- **Two tiers in one deployment.**
  - Most companies use the shared Neon database (project `learn-mcp`, branch `step-07`) with forced row-level security.
  - The enterprise company uses its own Neon project (`stockroom-enterprise`, branch `step-07`).
  - Each tier has its own Hyperdrive config, both with caching off.
- **One tenant context per request.** `{ orgId, userId, role, tier, database, requestId }` comes from the verified token. Membership and role are re-checked in D1 on every call. The tier comes from the `tenants` table and is cached in KV under `org:<orgId>:tenant`.
- **A tenant router** (`forTenant(ctx, ...)`) picks the database from an allow-list. Tools never know their tier.
- **Company tools.**
  - `list_my_companies` (to switch company, you reconnect).
  - `get_company_settings`.
  - Admin only: `update_company_settings` (append-only versions, cached in KV under `org:<orgId>:settings`), `invite_member` (link plus signed-in accept page) and `remove_member` (the removed person's next call is refused).
- **Helpers for later steps:** `tenantKey`, `tenantObjectName` and `TenantEnvelope`.
- **Scripts.**
  - `npm run db:migrate:all [-- --production]` runs the same migrations on every tenant database.
  - `npm run db:make-dedicated -- <admin-email> "<company>" --production` places a new company on the dedicated tier.
- **Tests:** 116 passing, including `test/tenancy/` (34). The suite fails on both planted bugs (TENANCY.md, section 5).

## Resources

| Resource | Name |
| --- | --- |
| Worker | `learn-mcp-step-07` |
| D1 (sign-in) | `learn-mcp-step-07-auth` |
| KV | `learn-mcp-step-07-tenant-kv` |
| Neon, shared | project `learn-mcp`, branches `step-07` (production) and `step-07-dev` |
| Neon, dedicated | project `stockroom-enterprise`, branches `step-07` (production) and `step-07-dev` |
| Hyperdrive | `learn-mcp-step-07` (shared), `learn-mcp-step-07-enterprise` (dedicated), both with caching off |

## How to confirm which database a company's queries reached

1. **Workers Logs.** Every tool call writes one line such as `{"event":"tool_call","org":"...","tier":"dedicated","tool":"list_orders","outcome":"ok"}`. In the Cloudflare dashboard, go to Workers, then `learn-mcp-step-07`, then Logs, and filter on `org` or `tier`.
2. **The data itself.** The dedicated company's orders exist only in `stockroom-enterprise`. In the Neon SQL editor, run `SELECT count(*) FROM orders WHERE org_id = '<id>'` with `set_config('app.tenant_id', '<id>', true)` on each project. It is non-zero in exactly one of them.

## Trying it in Claude and ChatGPT (two users, two companies)

- **User 1 (shared tier).** Connect, then ask: "List my last 5 orders", then "Change our currency to USD" (refused as a member, saved as an admin), then "Create an order for Hassan Stores, 2 bags of Basmati Rice, dated today".
- **User 2 (dedicated tier).** Sign up with a second email, then get placed with `db:make-dedicated`. Ask: "List my orders from today" (user 1's new order must not appear), "What are my company settings?" (still PKR, not user 1's USD) and "Which companies am I in?".
- **Why not "Show order E-1".** E-1 is company B's order in the test fixtures only (`test/tenancy/cross-tenant.test.ts`); it does not exist in production, and no tool looks an order up by its reference (`list_orders` filters by date, customer and product). That cross-company read is proven by the test suite; in production the proof is user 2 not seeing user 1's new order or settings.
- **Seeded 2026-12-08:** user 1's company has 141 sample orders on the production branch (`db:seed -- <email> --production`).
- **Known limitation:** the currency setting is a company preference only. Prices are stored in PKR and the tool descriptions say "Pakistani rupees", so changing the setting to USD changes no amounts or labels.
- **A user in two companies.** Disconnect and connect again, then pick the other company on the deployed picker. Ask "Which companies am I in?"

## Results (2026-12-08)

- **Claude, user 1** (`osama.minhas333`, "Osama Minhas's company", shared tier):
  - `claude.png` and `claude-2.png`: "List my last 5 orders" returned SO-1136, SO-1130, SO-1133, SO-1137 and SO-1129 (the seeded 2026 sample data, which runs to the end of December).
  - `claude-3.png`: Claude asked for the customer's email instead of guessing. After it was given, `create_order` made SO-20261208-WFR9ZS for Hassan Stores (2 × Basmati Rice 5kg, PKR 5,380, dated 2026-12-08).
- **ChatGPT, user 2** (`armanbusinesses9`, "Arman Businesses's company", dedicated tier):
  - `chatgpt.png`, `chatgpt-2.png` and `chatgpt-3.png`: one company (admin, current), 0 orders today, settings in PKR (defaults, not user 1's USD). 3/3 passed.
  - These were taken at 22:46, before user 1's order existed (22:53).
  - `chatgpt-4.png` (22:59, after the order): "List my orders from today" returned 0 orders. User 1's SO-20261208-WFR9ZS, dated the same day in the other company, did not appear. This is the production proof of isolation.

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 120 tests in the Workers runtime, including the cross-tenant suite

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-07-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8793/mcp

npm run db:migrate:all -- --production          # Neon migrations on every tenant database, as the owner role
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run deploy                                  # learn-mcp-step-07 on Cloudflare
```

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, and **120 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## Practice

Practice: 1 D, 2 B, 3 A, 4 C, 5 B, 6 D, 7 C, 8 A, 9 B, 10 C (10/10 against the answer key)

## Reflection

What I learned: I learned how one server can route shared and dedicated companies through the same tenant-aware tools without mixing their data.
What was hard and how I got past it: SQL isolation alone did not prove the router and caches were correct. Planting a wrong route and a cache key without the company made the tests fail, which showed why those boundaries also need checks.
What I will learn next on my own: I want to reproduce the removal and demotion tests myself and follow how an already connected user loses access.