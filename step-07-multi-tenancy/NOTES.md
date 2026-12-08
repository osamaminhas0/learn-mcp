# Step 07 notes: Multi-tenant MCP servers and databases

**Live MCP URL:** https://learn-mcp-step-07.osama-minhas333.workers.dev/mcp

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

## Practice

Practice: (write your own answers here, without AI, before opening the answers)

## Reflection

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
