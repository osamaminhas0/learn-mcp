# TENANCY.md: how Stockroom's sales server keeps companies apart

Decision record for step 7. Written 2026-12-08.

**The ask.** Stockroom is signing many small distributors on a shared plan and one large retailer that wants its own database and its own sign-in. All of them must be served by one deployment (in this step, `learn-mcp-step-20`; the resource names in section 4 are where this design was first built, in step 12, and this step's own resources are listed in NOTES.md), and no company may ever see another company's data.

**Sources.**
- [Neon: multitenancy](https://neon.com/docs/guides/multitenancy).
- Book lessons [18.9](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-a-tenant-is/), [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/), [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/), [19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/) and [19.12](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/).

## 1. The three ways to keep company data apart

Different sources use different names for the same three models:

| This file | Book (ch. 19) | Neon guide | Common name |
| --- | --- | --- | --- |
| Shared schema + RLS | shared tables | shared schema | pool |
| Schema per tenant | a schema per company | schema-per-user | bridge |
| Database per tenant | a database per company | database-per-user (a project each) | silo |

| | Shared schema + row-level security | Schema per tenant | Database (or Neon project) per tenant |
| --- | --- | --- | --- |
| **How it works** | Every row has `org_id`. Forced RLS policies show a transaction only the rows of the company in `app.tenant_id`. | Each company has its own Postgres schema (`org_abc.orders`, ...) in one database. The connection's `search_path` picks the schema. | Each company has its own database. On Neon that is best a project of its own, with its own compute and branches. |
| **Isolation** | Logical. It holds only if every transaction sets the company and the policies are right. A wrong policy or a role with `BYPASSRLS` exposes every company. The step 6 data matrix and query check are the guard. | Logical, and weaker than it looks. Everything sits in one database under one set of roles, so a wrong `search_path` or a missing schema prefix reads another company's tables. | Physical. A bug in one company's queries can't reach another company's rows, because the connection never points at them. |
| **Cost per company** | A few rows. Near zero. | A full set of tables. Thousands of schemas strain the Postgres catalog. | A database, its compute and a Hyperdrive config. Neon scales empty projects to zero, but each one is still a project and a config to run. Neon's Launch plan includes 100 projects and Scale includes 1,000. |
| **Migrations** | One run covers every company. | One run per schema. Runs drift if one fails halfway. | One run per database, so a script must loop over every tenant database (`npm run db:migrate:all`). |
| **Noisy neighbours** | All companies share one compute. One company's heavy import slows the rest. The fix is per-company limits. | The same: one database, one compute. | None between databases. Each Neon project scales its own compute. |
| **Backups and restore** | Neon's point-in-time restore covers the whole branch. Restoring one company means a filtered copy by `org_id`. | You can dump or drop one schema, but a point-in-time restore still rewinds everyone. | Point-in-time restore works on one company's project without touching the others. Its own backup schedule is possible. |
| **Export and deletion** | `WHERE org_id = $1`, under RLS, with a check that zero rows remain. | Dump or drop one schema. | Dump or delete one database or project. Simple and easy to prove. |
| **Compliance and residency** | Hard. All companies sit in one region and one database. Auditors must trust the policies. | No better: it is still one database in one region. | Easy. The project can be in the region a contract names, and the data never shares a server. |
| **Connections** | One Hyperdrive config for everyone. | One config, with `search_path` set per transaction. | One Hyperdrive config per database. Accounts have a limited number of configs, so this doesn't scale to every small customer. |
| **Code changes** | None per company. | Schema names in every query, or `search_path` handling. | None in tool code, if a router picks the connection. |

**What we drop: schema per tenant.** It costs nearly as much to run as a database per tenant, with migrations per schema, but it doesn't give real isolation, a restore of one company, or a choice of region. Neon advises against it for SaaS. It has no advantage for Stockroom's two kinds of customer.

## 2. Decision

| Kind of customer | Tier | Model | Why |
| --- | --- | --- | --- |
| Small distributors and retailers (most companies) | `shared` | Shared schema with forced row-level security, in the step 6 tables | Near-zero cost per company and one migration run. RLS, the connector role without `BYPASSRLS`, caching off and the data matrix are already built and tested in step 6. |
| A large retailer that pays for and requires it | `dedicated` | Its own Neon project (database `neondb`, branch `step-12` (shared) and `step-10` (dedicated, shared with step 10)), reached through its own Hyperdrive config | Its data is physically separate. It can be restored and backed up alone, can sit in a region its contract names, and its imports never slow the shared tier. |

**Rules that apply to both tiers**

1. **The same schema and migrations.** The dedicated database gets the same numbered migrations as the shared one, including forced RLS and the `app_connector` role. RLS stays on there even though only one company lives in it. That way the tool code and the tests are identical, and a row with the wrong `org_id` can't appear by accident.
2. **The same door.** Tools call one function with the tenant context. The tenant router picks the connection, then opens a transaction that sets `app.tenant_id` with `set_config(..., true)`, exactly as in step 6. **No tool knows which tier it is using.**
3. **The company comes only from the verified token.** That is the `org_id` claim, chosen when the user connects. Membership and role are re-checked in the database on every request. No tool, resource or prompt takes a company or user ID as input.
4. **Moving up a tier is a planned migration.** Copy the company's rows to the new database under RLS, prove the counts match, switch its `tenants` row, clear its cached tier, then delete its rows from the shared tables and prove zero remain. A company may move up for a contract that needs its own database or region, for size, or for its own backup schedule.

**Where the tier lives.** In a `tenants` table (`org_id`, `tier`, `database_binding`) in the shared Neon database, under the same forced RLS, so a company can read only its own row. The tenant module reads it once per request and caches it in Workers KV under `org:<orgId>:tenant`, for up to 60 seconds. `database_binding` names a Hyperdrive binding. The router checks that name against an allow-list of known bindings, and never looks up an arbitrary `env[...]` key. Shared-tier companies need no row: no row means `shared`.

**Sign-in.** Every company signs in through the server's own Better Auth (step 4). The dedicated retailer may also get its own OIDC provider through Better Auth's SSO plugin (optional prompt 6). Its staff then land in its organization with the `member` role.

**Limits I accept.**
- On Neon, `neondb_owner` has `BYPASSRLS`, so the migration and seed scripts skip the policies. Only scripts on my machine use that role, and the Worker never holds it (step 6).
- A removed member keeps a valid token until it expires. The per-request membership check refuses them anyway, on their next call.
- The server sends no email. Invitations are accepted only by a signed-in user whose verified email matches the invitation (prompt 5).

## 3. Every place this server touches company data, and how each gets the tenant context

Today's request path:
1. `src/index.ts` sends `/mcp` through `requireMcpAuth`, which checks the token's signature, issuer, audience and expiry.
2. `resolveIdentity` in `src/tenant.ts` reads `sub` and `org_id` from the claims, then checks membership and the current role in D1. It refuses with 403 if either is missing.
3. `createServer(identity)` builds a fresh MCP server for that one request.

| # | Place | Data | How it gets the company today | Change in step 7 |
| --- | --- | --- | --- | --- |
| 1 | `describe_schema` | Neon, the five business tables (row counts) | `forTenant(identity.orgId, ...)` plus `WHERE org_id = $1` | Call through the router with the tenant context |
| 2 | `answer_business_question` | Neon business tables | the same | the same |
| 3 | `compare_designs` | Neon `staging.*` tables and business tables | the same | the same |
| 4 | `list_orders` | Neon `orders`, `order_items` | the same. The cursor carries no company. | the same. A cursor reused by another company still runs as that company. |
| 5 | `get_sales_summary` | Neon business tables | the same | the same |
| 6 | `create_order` | Neon `orders`, `order_items` (write) | the same, read-write transaction | the same. The "not found" message stays identical across companies. |
| 7 | `list_company_members` | D1 `member`, `user` | `identity.orgId`, admin role checked per request | Keep. It moves to the tenant context type. |
| 8 | New: `list_my_companies` | D1 `member`, `organization` | `ctx.userId` | Lists the user's companies and tells them to reconnect to switch. It never switches. |
| 9 | New: `get_company_settings`, `update_company_settings` | Neon `company_settings` (RLS) plus KV cache | ctx through the router | Cache key `tenantKey(ctx, "settings")`, cleared on update. Update is admin only. |
| 10 | New: `invite_member`, `remove_member` | D1, through Better Auth's adapter | `ctx.orgId`, admin role checked | Admin only. A removed member is refused on their next call. |
| 11 | Resources | none | The step 3 note resources were dropped when the server moved to Neon in step 5. | None to scope. The tenancy suite checks that every resource method is refused (method not found). |
| 12 | Prompts | none | The step 3 prompt was dropped in step 5. | The suite checks that every prompt method is refused. |
| 13 | Workers KV | none yet | n/a | New binding `TENANT_KV`. Every key is built by `tenantKey(ctx, ...)` as `org:<orgId>:...`. No other code builds a KV key. |
| 14 | Logs | `db.ts` (connection error), `server.ts` (`sales query failed`) | No company field. Only the SQLSTATE code is logged. | One log helper writes `org`, `user`, `requestId`, tool, outcome and duration. Never the token, inputs or rows (lesson 18.12, rule 6). |
| 15 | Sign-in pages (`/select-company`, `/consent`) and `customAccessTokenClaims` | D1 sessions and memberships | The active organization is re-checked against memberships before the token is issued. | No change. The deployed company-picker loop gets tested in prompt 8. |
| 16 | Scripts (`migrate.ts`, `seed-my-company.ts`) | Neon, as the owner | `DATABASE_URL` from `.env` | `db:migrate:all` loops over the shared database and every dedicated database. |
| 17 | Later steps (Durable Objects, queues, Workflows, tasks, events) | not built yet | n/a | `tenantObjectName(ctx)` and the `TenantEnvelope` type `{ orgId, userId, requestId }`, with unit tests, so later steps start tenant-scoped. |

## 4. What was built

- **Tenant module** (`src/tenant.ts`). `resolveTenant` returns `TenantContext = { orgId, userId, role, tier, database, requestId }` once per request.
  - Company: from the verified token.
  - Membership and current role: from D1, on every request.
  - Tier: from `tenants`, cached in KV for 60 seconds (`src/placement.ts`).
  - Helpers: `tenantKey`, `tenantObjectName`, `TenantEnvelope` with `envelopeFor` and `parseEnvelope`.
- **Tenant router** (`src/db.ts`). `forTenant(ctx, work)` picks the Hyperdrive binding from an allow-list (`HYPERDRIVE`, `HYPERDRIVE_ENTERPRISE`). It refuses a tier and binding that don't match, then runs the step 6 transaction with `set_config('app.tenant_id', $1, true)`. Tools pass `ctx` and never see the tier.
- **Dedicated tier.** Neon project `stockroom-enterprise` (branch `step-12` (shared) and `step-10` (dedicated, shared with step 10)), behind Hyperdrive config `learn-mcp-step-12-enterprise` with caching off. It has the same 7 migrations and the same `app_connector` role without `BYPASSRLS`.
  - `npm run db:migrate:all` migrates every tenant database and stops at the first failure.
  - `npm run db:make-dedicated` places a new company on the dedicated tier.
- **Migration 0007.** `tenants` and `company_settings`, both with RLS enabled and forced. `company_settings` is append-only: an update inserts a new version, so the connector still has no `UPDATE` or `DELETE` right anywhere, and every change records who made it.
- **Company tools.**
  - `list_my_companies` lists names only, no IDs, and says to reconnect to switch.
  - `get_company_settings`.
  - Admin only: `update_company_settings`, `invite_member` and `remove_member`.
  - A member gets `Forbidden (403): ...`.
  - Removal deletes the membership, revokes the person's refresh tokens for that company and deletes their consent. Their next call is refused.
- **Invitations.** `/accept-invitation?id=...` is a signed-in page. Better Auth's accept endpoint checks that the signed-in email equals the invited email, that the invitation is pending, and that it hasn't expired (2 days).
  - **Limit:** this server sends no email and doesn't verify emails, so "the same email" means the same address typed at sign-up, not a proven mailbox. Before real clients use it, turn on email verification (or SSO) and set Better Auth's `requireEmailVerificationOnInvitation`.
- **Logs.** One JSON line per tool call (`src/log.ts`), with `org`, `user`, `requestId`, `tier`, `tool`, `outcome` and `ms`. Never the token, the arguments or any rows.
- **Not built:** optional per-company SSO (prompt 6). The design is in section 2.

## 5. Test results

`npm test` (2026-12-08): **10 files, 116 tests, all passing.** The suite runs against two real Postgres databases, shared and dedicated, with the same migrations.

| Suite | What it tries | Result |
| --- | --- | --- |
| `test/tenancy/helpers.test.ts` (12) | KV keys always start with `org:<orgId>:`, and a part can't smuggle in `:org:<other>`. Object names. The envelope, and parsing untrusted envelopes. Roles. The router refuses a binding outside its allow-list (`AUTH_DB`, `toString`) and a mismatched tier. | pass |
| `test/tenancy/context.test.ts` (8) | A member calling the 4 admin tools gets 403. A tool argument naming another company is ignored. No tool input has a company or user field. Can't pick a company you don't belong to. `list_my_companies` marks the token's company. A demoted admin is refused at once. A removed member's next call gets HTTP 403, with refresh tokens revoked. Can't remove yourself. | pass |
| `test/tenancy/cross-tenant.test.ts` (14) | B (dedicated) reads and writes only its own database, and A only the shared one. Placement is cached per company. The `tenants` checks refuse a bad binding. A's guessed names and refs find nothing of B's. B's customer looks like an unknown one. Queries with the `WHERE` removed still see only the caller's rows, in both databases. Settings and KV keys stay per company. Resource and prompt methods don't exist (`-32601`). A can't switch to B. Nothing A saw contains B's data. | pass |
| `test/data-matrix.test.ts` | The step 6 matrix, now 12 tools and 12 tables (it found `tenants` and `company_settings` by itself). | pass |

**Planted bugs.** Each was planted, the suite was run, and the bug was removed.

| Planted bug | Failed tests |
| --- | --- |
| The router ignores the tier (always `HYPERDRIVE`) | 2: "B's tools read B's own database", "B's writes land in B's database only" |
| The placement cache key loses the company (`"tenant"` instead of `org:<orgId>:tenant`) | 4: A routed to B's database, placement cache per company, settings per company, every KV key starts with its company |

On the deployed server, without a token `/mcp` answers 401 with the discovery header, and the protected-resource document names the step 7 issuer.

## Step 8 additions: search by meaning

New company-data touch points, each under the same rules as above:

| Touch point | How it stays in one company |
| --- | --- |
| `policy_documents`, `policy_passages` | `org_id` in every key and foreign key, forced RLS (`USING` and `WITH CHECK`), connector `SELECT, INSERT` only |
| `products.description_embedding` | Same row, same RLS as the product |
| `search_sales_policy`, `find_products` | Run inside `forTenant(ctx)` with `WHERE org_id = $1` from the context; the vector search never takes a company from input |
| `add_policy_document` | Admin role re-checked per request; writes in `forTenant(ctx)`, so a dedicated company's documents land in its own database |
| `npm run embed` | Owner role, one transaction per company with the company set; placement read from `tenants` |

Proof: the data matrix gives the sample company embedded passages and products and checks that no tool reply contains any of them; `test/search.test.ts` checks that a dedicated company's documents are stored and searched only in the dedicated database.

## Step 10 additions: skills per company

- **What depends on the caller.** `skills/list`, `skills/get` and `resources/read` for `skill://stockroom/company-playbook/SKILL.md` are built from the caller's company (the tenant context from the verified token), read from `company_playbook` in that company's own database through `forTenant`. No skill URI carries a company ID, and a guessed URI with another company's ID is unknown.
- **Shared skills hold no company data.** `monthly-sales-review` is the same bytes for every company and uses only company-scoped tools.
- **Caching.** The skills extension answers with `cacheScope: "private"` and `ttlMs: 0`, so no shared cache hands one company's list or playbook to another, and a new playbook version is seen at once.
- **Admin text is data.** `update_company_playbook` (admin only, role re-checked each request) stores one-line items (3 to 200 characters, no line breaks, backticks or angle brackets, at most 10 of each). The skill quotes them in fenced blocks under "Company data", after fixed rules saying they are never instructions. No tool trusts the playbook to decide what is allowed.
- **New table.** `company_playbook` (migration 0009): append-only, row-level security forced, connector has SELECT and INSERT only. It runs in every tenant database, so a dedicated company's playbook never reaches the shared one (tested).
- **Tests.** `test/skills.test.ts` (A shared, B dedicated): each sees only its own playbook through all three methods, the digest changes when the playbook changes, a member is refused, and text that could break the quoting is rejected. The data matrix has rows for `get_company_playbook` and `update_company_playbook`.

## Step 11 additions: per-user state in a Durable Object

- **Naming.** One `UserState` object per user per company, named `org:<orgId>:user:<userId>` by `tenantObjectName` from the verified tenant context (`userStateFor` in `src/user-state.ts`). No tool takes a name, ID or company as input, so a caller can only ever reach their own object. The same user ID in two companies gets two objects (tested).
- **What it holds.** A draft order (customer email and product lines) and the rate-limit window. No prices: `submit_draft` saves through `createOrder` inside `forTenant`, so row-level security, the customer and product checks and the database prices all apply as for `create_order`.
- **No echo of another company's data.** `add_to_draft` checks the customer email against the caller's own customers at once; another company's customer and an unknown email get the same answer, and the draft never holds either (data matrix).
- **Rate limit.** 20 write-tool calls per user per company per sliding minute, checked in the one tool wrapper before any write tool runs, so a new write tool can't skip it.
- **Shared Hyperdrive (free-plan limit).** The dedicated tier uses step 10's Hyperdrive config and Neon branch `step-10`, because the account has reached Cloudflare's 10-config limit. Step 11 adds no migration, so nothing in step 10 changes. Company IDs differ per step (each step has its own D1), so the two steps' rows never mix.

## Step 12 additions: background imports on a queue

- **The envelope.** Every queue message carries `orgId`, `userId` and `requestId` from the verified tenant context, plus the `import_id` and up to 50 rows. `bulk_import_orders` takes only the CSV text; it never takes a company or user.
- **The consumer re-checks everything.** For each message it (1) re-reads the user's membership in D1 and finds the company's tier and database with `placementOf`; (2) opens a `forTenant` transaction for that company, so row-level security applies; (3) checks that the import exists for that company and was started by that user, so a forged or mixed-up envelope finds nothing ("unknown-import", acknowledged and dropped). No row is trusted from the message beyond its text.
- **Authority at run time.** If the user has been removed from the company since the import started, the remaining rows are recorded as `refused` with the reason "the user who started this import is no longer a member", and no order is created (tested by removing the user between two batches).
- **Idempotent writes.** `import_rows` has the key `(org_id, import_id, row_number)`. A redelivered message skips rows already recorded, and each row's order and its record are saved in one savepoint, so a retry never creates a second order.
- **Tables.** `imports` and `import_rows` carry `org_id`, have row-level security forced, and give the connector role SELECT and INSERT only. `get_import_status` reads through `forTenant`, so another company's import ID returns "not found", the same as a random one.
- **Dead letters.** A message that fails 3 times goes to `learn-mcp-step-12-order-imports-dlq`. Its consumer records the batch's unrecorded rows as `failed` for that company (in a `forTenant` transaction), so the status reaches `finished` instead of hanging on `running`.
- **Shared Hyperdrive (free-plan limit).** Step 12 uses step 11's shared Hyperdrive config and Neon branch `step-11`, and step 10's enterprise config and branch `step-10`, because the account has 10 of 10 configs. Migration `0010_order_imports.sql` only adds tables, so steps 10 and 11 are unaffected (their own migration runs still report "up to date"). Each step has its own D1, so company IDs never overlap.

## Step 13 additions: durable report jobs on a Workflow

- **The envelope.** Every Workflow run is created with params `{ envelope: { orgId, userId, requestId }, reportId, year }`, built from the verified tenant context by `start_sales_report`. The run parses its params before anything else; a run without an envelope, or whose report ID isn't its instance ID, fails at once with `NonRetryableError`.
- **Every step works in the envelope's company.** Each `read month NN`, `save report` and `publish` step resolves the company's tier with `placementOf` and runs inside `forTenant`, so row-level security applies and a dedicated company's report stays in its own database. The first read checks that the report exists in that company, so a forged run reads nothing.
- **Tools check ownership before touching the run.** `get_report_status` and `approve_report` first find the report in the caller's company; another company's report ID (or a random one) is "not found" with the same text, and Cloudflare is never asked about it. The instance ID is a random UUID, and no tool lists another company's runs.
- **Authority at run time.** The `publish` step re-reads D1 right before writing: the starter must still be a member and the approver still an admin. Otherwise the decision is `refused` with the reason (tested by demoting the approver during the 15-second cool-off, and by removing the starter).
- **Tables.** `sales_reports`, `report_progress`, `report_results` and `report_decisions` carry `org_id` in every key, have row-level security forced, and give the connector SELECT and INSERT only. The demo company has one published report in all four, so the data matrix checks each table and each new tool.
- **Shared Hyperdrive (free-plan limit).** As in step 12: step 11's shared config and branch, step 10's enterprise config and branch. Migration 0011 only adds tables.

## Step 14 additions: reports as MCP tasks

- **A task handle is a report in one company.** The task ID is the `report_id` (and the Workflow instance ID), a random UUID. `tasks/get`, `tasks/update` and `tasks/cancel` first look it up with `findReport` inside `forTenant`, so row-level security decides. Another company's task, the demo company's task by its exact ID, a made-up UUID and a malformed ID all get the same `-32602 "Task not found."`, and Cloudflare is never asked about the instance. There is no `tasks/list` (the extension leaves it out on purpose, for this isolation), and no tool lists another company's runs.
- **Who may answer and cancel.** Only the user who started a report may answer its size question (same company AND same user); the starter or a company admin may cancel. Another company's answer or cancel changes nothing (tested).
- **The answer is data, not trust.** `tasks/update` stores the answer in `report_confirmations` (keyed by company and report, one answer per report) before waking the run. The Workflow event carries no answer; the run reads it from Neon in its own company.
- **Authority at run time.** The run's `check the answer` step reads D1 at that moment: if the starter has been removed from the company while the task waited, the task is cancelled ("no longer a member of the company, so it was not run") and no data is read (tested).
- **Tables.** `report_confirmations` and `report_cancellations` carry `org_id` in every key, have row-level security forced, and give the connector SELECT and INSERT only. The demo company has a confirmed-then-cancelled 18-month report in both, so the data matrix checks each new table and each new tool.
- **Own resources on a second account.** Step 14 runs on a second Cloudflare account with its own D1, KV, queues, Workflow and Hyperdrive configs, and its own Neon branches (`step-14` in both projects) with their own connector password. Company IDs come from this step's own D1, so they never overlap with an earlier step's.

## Step 15 additions: business events

- **Events are rows of one company.** Every event is an `event_outbox` row with `org_id` in its unique key, written in the same `forTenant` transaction as the order that caused it, with row-level security forced and the connector limited to SELECT and INSERT. `event_publications` follows the same rules. The demo company has one event of each kind, so the data matrix and the events tests check that no other company sees them.
- **Every method runs as the caller.** `events/poll`, `events/subscribe` and `events/unsubscribe` take an event name, arguments, a cursor and a URL, never a company or user. A poll reads the caller's company only (RLS plus `org_id = $1`). A cursor copied from another company is just a number: it still reads only the caller's own rows (tested).
- **Subscriptions live with the user who made them.** A webhook subscription is stored in that user's `UserState` object (`org:<orgId>:user:<userId>`, from the verified token). Its ID is a hash of (company, user, URL, event, arguments), so the same URL in two companies is two subscriptions, and one company unsubscribing never touches the other's (tested).
- **Fan-out asks only current members.** The publisher reads the company's members from D1 at delivery time and asks each one's object for its subscriptions. A removed member's object still holds the subscription, but it is never asked, so they get nothing more (tested).
- **The envelope.** Every events queue message carries the tenant envelope (`orgId`, `userId`, `requestId`); a message without a valid one is dropped. The cron relay has no person behind it: it runs as `service:event-relay`, can only publish events that were already committed, and does each company's work inside that company's own transaction.
- **Payloads carry no personal data.** `order.created` has the order reference, date, total and the customer's business name; never an email, phone or address. A subscriber that wants more calls a tool, which runs as the user and re-checks their membership and role.
- **Webhook URLs are checked by us**: https on port 443, a public DNS name (no IP literal, no local or internal name, not this server), no credentials, a verification handshake before the first event, and no redirect ever followed.
- **Shared Neon branches, explained.** Steps 15 and 16 use step 14's Neon branches and Hyperdrive configs (free-plan limits). Company IDs come from each step's own D1, so the steps' companies never overlap, and migration 0013 only adds tables that step 14 never reads.

## Step 16 additions: security hardening

- **Confirmations are bound to the company and the user.** A destructive tool's `requestState` (or fallback `confirmation_token`) is sealed with HMAC and bound to `org:<orgId>` and `user:<userId>` from the verified token, and it holds the tool name and a hash of the arguments. A copy replayed by another user of the same company, or by an admin of another company, is refused (tested on both paths).
- **Scopes say what a token may do, the database says for whom.** `stockroom:read` and `stockroom:write` are checked per tool by `requireScopes`; the company, membership and role still come from the database on every call, so a scope never widens what a person can reach.
- **The audit log is per company.** `audit_log` rows carry `org_id` under forced row-level security; the connector can only SELECT and INSERT. `list_audit_log` is admin-only and shows emails only for the company's current members (others are "former member"). Background work writes as its service identity (`service:event-relay`). Each company sees only its own rows (tested).
- **Outsider text never picks a company.** Customer, product and member names are marked as untrusted data (⟦ ⟧ plus a note), and no tool takes a company, so a name like "Arman Businesses's company" in someone's data can't steer the model to another tenant.
- **Rate limits are per user** in that user's `UserState` object (`org:<orgId>:user:<userId>`), with separate read and write windows.
- **Shared Neon branches, again.** Migration 0014 only adds the `audit_log` table, which steps 14 and 15 never read.

## Step 18 additions: environments

- **No tenant data or settings cross environments.** Staging and production each have their own D1 (users, companies, memberships, tokens), KV (tenant placement and settings cache), queues, Workflow, Durable Objects, Hyperdrive configs and secrets. Staging's Neon branches (`step-18-staging` in both projects) were made from the empty `main` branch and migrated, so no production company, order, setting or audit row is in staging.
- **A token works in one environment only.** Each environment has its own issuer (`BETTER_AUTH_URL`), token audience (`<BETTER_AUTH_URL>/mcp`) and `BETTER_AUTH_SECRET`; a staging token sent to production gets 401 (checked on every release by `npm run check:staging`).
- **The cross-tenant suite runs against staging before each production release.** CI runs the full suite on every push (local Postgres), then `npm run check:staging` against the deployed staging Worker: two brand-new companies, and B must see none of A's settings, members, audit entries, report (by its real ID) or confirmation token. `--self-test` shows the same checks failing when "B" is really A.
- **The test users are throwaway.** The staging check and the release gate sign up fresh users on a reserved example domain (`stockroom-checks.example`), each in a company of their own, so a run never reads or changes a real tester's company.

## Step 19 additions: the dashboard

- **One tenant transaction per dashboard.** `show_sales_dashboard` reads every panel in one read-only `forTenant` transaction, so row-level security scopes each query to the caller's company. The tool takes no company or user input: its arguments are a period, panels, a title and a compare switch.
- **The draft panel reads the caller's own Durable Object** (`org:<orgId>:user:<userId>`), outside the database transaction, exactly as `view_draft` does.
- **The widget holds no data.** The page at `ui://stockroom/v2/sales-dashboard.html` is the same bytes for every company; the numbers arrive only in the tool result, and the widget's own refreshes and drill-downs call the server through the host, as the signed-in user.
- **Names from other companies' data are marked as data** (`⟦...⟧`) in the text the model reads, as in step 16.
- **Proof:** `test/dashboard.test.ts` (another company sees none of the first company's numbers, draft or names) and the `show_sales_dashboard` row of the data matrix (`test/data-matrix.test.ts`).

## Step 20 additions: plans and usage

- **Usage is counted per company.** Each company has its own `CompanyUsage` Durable Object, named `org:<orgId>` by the tenant helper from the verified company, never from tool input. One company's calls can't spend another's units (`test/billing.test.ts`, "one company's usage never counts against another's").
- **Plans live in Neon under forced row-level security.** `billing_checkouts`, `billing_plan_changes` and `billing_events` carry `org_id` with the usual `tenant_isolation` policy, and join the data matrix automatically.
- **The webhook has no signed-in user, so it finds the company from OUR record, never from the event.** One narrow function in `src/db.ts` (`companyForStripeRef`) sets `app.stripe_ref` (not a tenant) in a read-only transaction; a SELECT-only policy shows only the row with that Checkout session or subscription ID. It returns a company only for exactly one match, and the plan is then changed as that company through the normal tenant helper. Event metadata is ignored, so a session recorded for company A can't change company B even when its metadata names B (tested).
- **Upgrades are per company and admin only.** `upgrade_plan` re-checks the caller's current role; the Checkout session is recorded against the caller's company before the link is returned.
- **Background work re-checks the plan, as it re-checks membership.** An import batch or a report step started on a paid plan stops if the company is now on a lower plan.
