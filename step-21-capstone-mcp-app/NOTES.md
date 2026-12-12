# Step 21: Stockroom Inventory (capstone)

**Live `/mcp` URL:** https://learn-mcp-step-21.osama-minhas-3.workers.dev/mcp
**Staging:** https://learn-mcp-step-21-staging.osama-minhas-3.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png), [claude-3.png](screenshots/claude-3.png), [claude-4.png](screenshots/claude-4.png), [claude-5.png](screenshots/claude-5.png), [claude-6.png](screenshots/claude-6.png), [claude-7.png](screenshots/claude-7.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png), [chatgpt-4.png](screenshots/chatgpt-4.png), [chatgpt-5.png](screenshots/chatgpt-5.png), [chatgpt-6.png](screenshots/chatgpt-6.png), [chatgpt-7.png](screenshots/chatgpt-7.png), [chatgpt-8.png](screenshots/chatgpt-8.png), [chatgpt-9.png](screenshots/chatgpt-9.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

Stockroom Inventory is Stockroom's next product: an inventory and purchasing app for small distributors and retailers. Staff run the stockroom by asking Claude or ChatGPT, and the right screen appears in the chat. It is a new product, not the sales assistant from steps 1 to 20: it starts from a copy of step 20 (with the 2026-12-10 audit fixes merged in) for the auth, tenant, widget-build, security and test plumbing, and replaces all the sales code.

## Agreed design (2026-12-10)

### Tenants and roles

- **Companies (tenants):** Better Auth organizations, as in step 4. The company comes only from the verified token; no tool takes a company or user ID.
- **Roles:** `staff` and `manager` (plus the organization `owner`, who counts as a manager).
  - Staff: look up stock, record stock movements, draft purchase orders, start imports, search supplier terms.
  - Manager: everything staff can do, plus approve and cancel purchase orders, confirm deliveries against a PO, add supplier documents, manage members and read the audit log.
- **Tier:** shared tables with row-level security only. The enterprise tier is left out (see below).
- **Authority:** membership and role are re-checked in the database on every request, and again before each consequential step of background work (each imported row, each Workflow step that writes or sends).

### Data model (Neon, 3NF, every table has `org_id` and forced RLS)

| Table | Holds | Notes |
| --- | --- | --- |
| `products` | SKU, name, unit, reorder point, reorder quantity, unit cost | SKU unique per company |
| `suppliers` | name, email, lead time in days | |
| `supplier_prices` | which supplier sells which product, at what price | append-only; the current price is the newest row |
| `stock_movements` | every change in stock: receipt, sale, adjustment, count | append-only; quantity signed |
| `stock_on_hand` (view) | current stock per product | the sum of movements, so stock is never stored twice |
| `purchase_orders` + `purchase_order_events` | supplier, reference, requested by, note; each status change (`pending_approval`, `approved`, `sent`, `received`, `cancelled`) is a new event row | the reference is fixed by what is ordered, for idempotent retries; the status is the newest event (`purchase_order_status` view), so the connector needs no UPDATE right |
| `purchase_order_lines` | product, quantity, unit price | |
| `supplier_documents` + `supplier_passages` | supplier terms, return rules, catalog text, and their bge-m3 embeddings | pgvector, same RLS |
| `imports` + `import_rows` | CSV import runs and each row's outcome | `done`, `failed` (with a reason) or `refused` |
| `po_reminders` | reminders the PO Workflow sent | |
| `supplier_outbox` | the "sent to supplier" record of an approved PO | no real email is sent |
| `audit_log` | who did what, append-only, no arguments stored | from step 16 |

### Tools (annotations in brackets)

| Tool | Who | What | Screen |
| --- | --- | --- | --- |
| `show_stock` | staff | stock on hand, filter by low stock or search | stock table |
| `open_reorder_form` | staff | the reorder form for low-stock products, suggested quantities filled in | reorder form |
| `create_purchase_order` | staff | a PO from the form or chat, status `pending_approval` | PO card |
| `get_purchase_order` | staff [read-only] | one PO with its lines, status and history | PO card |
| `list_purchase_orders` | staff [read-only] | POs by status | |
| `approve_purchase_order` | manager | approves and starts the approval Workflow | PO card |
| `cancel_purchase_order` | manager [destructive, confirmed by elicitation] | cancels, decided in the database under an advisory lock | PO card |
| `confirm_delivery` | manager | records the receipt as stock movements and wakes the Workflow | PO card |
| `record_stock_movement` | staff | an adjustment or count, with a reason | |
| `list_suppliers` | staff [read-only] | suppliers and what they sell | |
| `show_inventory_dashboard` | manager [read-only] | KPIs: stock value, items below reorder point, open POs, late deliveries | KPI dashboard |
| `import_csv` | staff (stock count), manager (price list) | queues a stock count or a supplier's price list; prices are money, so a price list is a manager's import | |
| `get_import_status` | staff [read-only] | progress and each failed row's reason | |
| `search_supplier_terms` | staff [read-only] | search by meaning, cites document and line or abstains | |
| `add_supplier_document` | manager | stores and embeds a supplier document | |
| `list_company_members`, `invite_member`, `remove_member` | manager | members, from step 4 | |
| `list_audit_log` | manager [read-only] | the audit log, from step 16 | |
| `list_my_companies`, `get_company_settings`, `update_company_settings` | staff / manager [settings change destructive, confirmed] | the caller's company, currency and late-delivery reminder days | |

Every list result is paginated and summarized. Every row shown to the model carries its ID, so two products or suppliers with the same name are never merged (the lesson of audit finding F).

### Screens (MCP Apps widgets, React)

- **Stock table:** stock on hand, low-stock rows highlighted, a "reorder" action.
- **Reorder form:** low-stock products with suggested quantities and suppliers; submit calls `create_purchase_order`.
- **PO card:** one purchase order, its status timeline and the actions the caller's role allows.
- **KPI dashboard:** stock value, items below reorder point, open and late POs.

The pages hold no data and use versioned `ui://stockroom-inventory/v1/...` URIs, as in steps 9 and 19.

### Extras chosen

| Extra | The client's need | Why something simpler isn't enough | Running cost |
| --- | --- | --- | --- |
| **Workflows: PO approval** | A manager approves a PO, it is sent to the supplier, then the shop waits days for the delivery and needs reminders when it is late. | A tool call can't wait days, and a cron job would have to rebuild each PO's state. A Workflow keeps each PO's steps, retries and waits (`waitForEvent` for the delivery, `step.sleep` between reminders), and re-checks the approver's authority before sending. | Included in Workers Free at demo scale; on Workers Paid it is part of the $5 a month base plan at a shop's volume (a few POs a day). |
| **Queues: CSV import** | Staff upload a stock count or a supplier's price list with hundreds of rows. | One tool call would time out and lose everything on one bad row. A queue processes rows in batches, retries only unexpected errors, reports each bad row's reason and sends repeated failures to a dead-letter queue. | Included in Workers Free at demo scale; a weekly count is a few thousand operations a month. |
| **Search by meaning (pgvector)** | Staff ask "can we return damaged cartons to this supplier?" and need the answer from the supplier's terms, with the line it comes from. | Keyword search misses paraphrases ("broken boxes"). pgvector in the same Neon tables keeps the same RLS, and the search cites or abstains, measured by a retrieval question set in CI. | Workers AI `bge-m3` embeddings are within the free daily allowance at this volume; storage is a few MB in Neon. |

### Extras left out

- **Reference data and starter prompts:** supplier terms are searched by meaning instead; prompts are rarely used by clients now.
- **Company sign-in (SSO):** small shops sign in with email; none of them has an identity provider.
- **Enterprise tier:** no customer requires a dedicated database; shared tables with RLS meet the need.
- **Fast, slightly stale data (KV):** used only for per-company settings already in the base; no extra catalog cache is needed at this size.
- **Know-how (Skills):** the reorder logic lives in `open_reorder_form`'s suggestions; a skill adds nothing a small shop needs yet.
- **Consistent per-user state (Durable Objects):** a PO is created in one call from the reorder form, so no draft spans messages. The step 11 rate limiter stays, as a security control, not as this extra.
- **Long-running work (Tasks):** no report runs long enough to need one.
- **Events:** clients don't yet show events to users; the PO card shows the status instead.
- **Self-serve plans and billing:** Inventory is sold as an add-on to the existing Stockroom subscription and invoiced, so no Stripe checkout is built here.
- **Directory listing:** sold directly to existing Stockroom customers, so no directory submission is needed.

### Resources (Cloudflare account 3, new Neon project)

- Workers `learn-mcp-step-21` and `learn-mcp-step-21-staging`.
- D1 sign-in databases `learn-mcp-step-21-auth` and `learn-mcp-step-21-staging-auth`.
- Neon project `stockroom-inventory` with branches `production` and `staging`, each behind its own Hyperdrive config (query caching off).
- KV namespaces for per-company settings (production and staging).
- Queues `learn-mcp-step-21-imports` and its dead-letter queue (and the staging pair).
- Workflow `learn-mcp-step-21-po-approval` (and the staging one).
- CI: `.github/workflows/step-21.yml`.

### Who does what

- **Claude:** the code, tests, evals, resources, deploys, SECURITY.md, ARCHITECTURE.md and the technical parts of NOTES.md and CLIENT.md, plus the interview questions for the client.
- **Me:** the interview with a real shop, the screenshots, the demo and defence videos, the practice questions, the required-reading paragraph and the Reflection.

## Deployed (2026-12-10)

- Production and staging Workers deployed on Cloudflare account 3; `/mcp` answers 401 without a token and the protected-resource metadata answers 200 on both.
- Neon project `stockroom-inventory` (`calm-union-77114294`, aws-us-east-2): branches `production` and `staging`, migrations 0001 to 0005 applied to each, a separate `app_connector` password per branch (only inside Hyperdrive).
- Hyperdrive `learn-mcp-step-21` and `learn-mcp-step-21-staging` (query caching off); D1 sign-in databases migrated; KV, queues and DLQs, and the two Workflows created on deploy.
- Fresh `BETTER_AUTH_SECRET` and `CONFIRM_SECRET` for each environment, never printed or stored in files.
- **Cross-tenant check on staging** (`npm run check:staging`, 2026-12-10): 16 of 16 PASS (two new users, settings, members, audit log, an import by its real ID, a replayed confirmation token, purchase orders and stock; production refuses a staging token; both refuse no token). With `--self-test` (B secretly A) 6 checks FAIL, as they must, so the checks catch a leak. The first run of the day stopped at sign-in with HTTP 400 seconds after the secrets were set; the run right after passed.
- **Release 1.3.1** (2026-12-10, about 21:30 UTC): tests, then staging, the cross-tenant check again (16 of 16 PASS), the eval gate (PASSED), then production. Both `/mcp` URLs answer 401 without a token with `X-Stockroom-Release: 1.3.1`. Steps and Worker versions in [CHANGELOG.md](CHANGELOG.md). Checked again on 2026-12-11: production answers `1.3.1; version=0d3e64f6…`, staging `1.3.1; version=ba87d5ca…` (CI's staging deploy of the same commit).
- **CI green on GitHub (2026-12-10, commit `2d75eda`):** [step-21 run](https://github.com/osamaminhas0/learn-mcp/actions/runs/48652830326): tests, staging deploy, cross-tenant check on staging and the eval gate all passed; the production job waits for the manual approval on the `production` environment. Steps 8 to 21 also passed on the same commit when the `step-21-done` tag was pushed.

## Seeded data (2026-12-10)

Both users signed up first (checked in D1: `<claude-user-email>` in "Osama Minhas's company" and `<chatgpt-user-email>` in "Arman Businesses's company", each the company's admin, which counts as manager). Then `npm run db:seed -- <email> --production` loaded each company, and a count per company (filtered by `org_id`) confirmed: 10 products (4 at or below their reorder point), 2 suppliers, 10 prices, the two terms documents as 15 embedded passages (8 + 7).

**Prompts to try** (switch on only the step 21 connector):
- "Give me an overview of the stockroom." → KPI dashboard
- "Which items are running low? Let's reorder them." → reorder form, then PO card
- "Approve that order." → PO card; after about a minute it shows sent
- "Can we return damaged cartons to Karachi Grains?" → cited rule
- "What do we have in stock?" → stock table

## Results in Claude and ChatGPT (2026-12-10)

Each screenshot was checked, then confirmed in the production audit log (company, tool, outcome; times in UTC).

| Client, user | Screens shown | Audit log (that company only) |
| --- | --- | --- |
| **Claude**, `<claude-user-email>` (Osama Minhas's company): `claude.png` to `claude-7.png` | KPI dashboard (stock value PKR 152,680, 4 of 10 below reorder point, nothing waiting or late), stock table with the 4 low items and the "Reorder" action, reorder form (all four from Karachi Grains, estimated PKR 105,550), and a supplier-terms answer quoting Karachi Grains rule 5 with its document and rule number | 13:21:20 `show_inventory_dashboard` ok, 13:21:23 `show_stock` ok, 13:21:55 `open_reorder_form` ok, 13:22:10 `list_purchase_orders` ok, 13:22:58 `search_supplier_terms` ok |
| **ChatGPT**, `<chatgpt-user-email>` (Arman Businesses's company): `chatgpt.png` to `chatgpt-9.png` | Stock table (all 10 products, 4 low), reorder form (same suggestions), KPI dashboard | 13:24:28 `show_stock` ok, 13:24:45 `open_reorder_form` ok, 13:24:53 `show_inventory_dashboard` ok |

- Stock value checked by hand from the seed: 7×1,200 + 9×5,600 + 12×600 + 3×2,850 + 80×165 + 15×1,350 + 9×320 + 60×450 + 22×520 + 48×70 = PKR 152,680, as both clients show.
- **The search abstained honestly where it should:** the terms speak of damaged *bags*, not cartons, and Claude said so instead of inventing a carton rule.
- **Purchase order created (`claude-7.png`):** after Create was pressed on the reorder form, the widget showed `PO-20261210-MCSYM8` to Karachi Grains, PKR 105,550, waiting for a manager's approval. Audit log: 13:30:05 `create_purchase_order` ok. Database: the PO's only event is `pending_approval`, and the supplier outbox is empty, so nothing goes to the supplier until a manager approves.
- **A bug the screenshots found, fixed the same day:** `PO-20261210-MCSYM8` was approved at 13:32:02 and its delivery confirmed at 13:32:19, before the Workflow's one-minute send. The database has no `sent` event and an empty supplier outbox, yet the PO card showed "Sent" in green: it coloured every step up to the current status. Two fixes: (1) `confirm_delivery` now accepts only an order that was sent; an approved one is refused with "not sent to the supplier yet … check again in a minute" and the stock is unchanged; (2) the card colours only the steps the order's history really has (`widgets/po-card/steps.ts`). Four new tests, then both environments were redeployed and the staging cross-tenant check passed again. That screenshot is not used; the PO stays in the history as it happened.
- **"Approve that order" (asked before Create was pressed) found nothing to approve:** the reorder form's Create button had not been pressed, so no purchase order existed (0 in both companies). Claude checked with `list_purchase_orders` and asked, rather than approving something that didn't exist. The PO card and the approval Workflow are shown by the tests (`test/po-workflow.test.ts`), not by these screenshots.
- **Tenant isolation:** each user's calls appear only in their own company's audit log, and each sees only their own seeded stock. The staging cross-tenant check (16 of 16) is above.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    C[Claude / Claude Desktop]
    G[ChatGPT]
  end
  C & G -->|Streamable HTTP, bearer token| W
  subgraph W[Worker learn-mcp-step-21]
    I[index.ts: /mcp, OAuth, queue consumers] --> T[tenant.ts: company, user, role from token + D1]
    T --> S[server.ts: 22 tools, scopes, rate limit, audit, confirmations]
    S --> F[feature modules: inventory, purchase-orders, dashboard, imports, supplier-terms, settings, members]
    F --> DB[db.ts forTenant: BEGIN + set_config app.tenant_id]
  end
  T --> D1[(D1: Better Auth users, orgs, members)]
  S --> DO[(Durable Object UserState: rate limits)]
  F --> KV[(KV: per-company settings)]
  DB -->|Hyperdrive, caching off| N[(Neon stockroom-inventory: forced RLS, pgvector)]
  F -->|sendBatch| Q[[Queue imports]] -->|consumer, re-checks role per row| F
  Q -->|3 failures| DLQ[[imports-dlq: rows marked failed]]
  S -->|approve| WF[[Workflow po-approval: cool-off, re-check approver, send, wait for delivery, reminders]]
  WF --> F
  F -->|embed| AI[Workers AI bge-m3]
  S -.->|ui:// widgets| UI[React widgets: stock table, reorder form, PO card, KPI dashboard]
```

The boundaries are written down in [ARCHITECTURE.md](ARCHITECTURE.md) (rules R1 to R7, checked in CI by `scripts/check-architecture.sh`), the threat model in [SECURITY.md](SECURITY.md), the release checklist and rollback in [RELEASE.md](RELEASE.md), the logs and traces in [OBSERVABILITY.md](OBSERVABILITY.md), and each release in [CHANGELOG.md](CHANGELOG.md).

## Core rows, and where each is met

| Core row | Where it is in this step | Proof |
| --- | --- | --- |
| Remote server, good tools | 22 tools in `src/server.ts` and the feature modules, each with a Zod input and output schema, a title, `readOnlyHint` on every tool and `destructiveHint` and `idempotentHint` on the write tools, and recoverable errors (`databaseError`, `ToolProblem`) | `test/inventory.test.ts`, `test/po-workflow.test.ts`; the tool-choice eval (below) |
| Sign-in, many companies | Better Auth + D1 with the organization plugin (`src/auth.ts`, `src/auth-config.ts`); roles staff and manager resolved per request in `src/tenant.ts` and re-checked in the database | `test/auth.test.ts`, `test/roles.test.ts` |
| Tenant isolation everywhere | `org_id` on every table with forced row-level security (`db/migrations/0002` to `0005`), one `forTenant` transaction helper (`src/db.ts`), `org:` names only from `src/tenant.ts`, the tenant envelope on every queue message and Workflow run | `test/tenancy/` (cross-tenant suite), `test/architecture.test.ts`, the staging check 16 of 16 (above) |
| Business data | Products, suppliers, prices, stock movements and purchase orders in 3NF (data model above); stock is the sum of movements, a PO's status is its newest event | `db/migrations/0003_inventory.sql`, `test/inventory.test.ts` |
| Screens in the chat | Stock table, reorder form, PO card and KPI dashboard (`widgets/`), chosen by the model from intent | `claude.png` to `claude-7.png`, `chatgpt.png` to `chatgpt-9.png`; `test/widgets.test.ts`, `test/po-card-steps.test.ts` |
| Safe against attack | Threat model and ranked risks in [SECURITY.md](SECURITY.md): token audience, scopes per tool, elicitation (or the two-call fallback) before cancelling a PO or changing settings, supplier and order notes fenced as untrusted data (`src/untrusted.ts`), rate limits, append-only audit log | `test/security.test.ts` |
| Proven and observable | Unit and integration tests in the Workers runtime against real Postgres, the retrieval set and the tool-choice eval, structured logs and spans ([OBSERVABILITY.md](OBSERVABILITY.md)) | Evaluation results (below), `test/observability.test.ts`, `test/evals-contract.test.ts` |
| Production | Staging and production Workers with their own resources, CI/CD with a staging cross-tenant check, an eval gate and a manual approval (`.github/workflows/step-21.yml`), the release checklist and rollback ([RELEASE.md](RELEASE.md)) | The staging check and the recorded eval gate (`evals/staging-pass.json`) |
| A price | Running costs and the monthly price (Price, below, and [CLIENT.md](CLIENT.md)) | CLIENT.md's price feedback |

## Evaluation results

**Automated (every push, `.github/workflows/step-21.yml`):** typecheck, architecture check, 203 tests in 18 files in the Workers runtime against a real Postgres with forced RLS (run again on 1.3.1, 2026-12-11), including the cross-tenant suite (`test/tenancy/cross-tenant.test.ts`), the Workflow, queue and search tests, and the retrieval question set with the offline test embedder. Latest green run: [step-21, 2026-12-10](https://github.com/osamaminhas0/learn-mcp/actions/runs/48652830326).

**Retrieval (supplier terms), measured with the real bge-m3 on 2026-12-10** (`npm run eval:retrieval`, 12 answerable questions, 4 off-topic):

| Measure | Result |
| --- | --- |
| Right passage in the top three | 10 of 12 |
| Right passage first | 7 of 12 |
| Off-topic questions correctly abstained | 4 of 4 (highest off-topic score 0.549) |
| Answerable questions wrongly abstained | 1 of 12 (t-7, 0.506) |
| Threshold | 0.55, chosen from the sweep in `evals/retrieval-sweep-bge-m3.txt`: it leans to abstaining, because a wrong supplier rule costs more than "I couldn't find it" |

t-6 is ambiguous across suppliers (both have a minimum-order rule); passing the `supplier` argument fixes it, and the tool description tells the model to.

**Tool choice (the 25 prompts in `evals/cases.json`):** a manual pass in Claude and ChatGPT against staging, graded from the audit log; the table is in [evals/RESULTS.md](evals/RESULTS.md). **Claude: 22/25** (staff 10/12, manager 12/13), run on 2026-12-10 against production, because staging has no seeded company. The misses: a shelf count with no tool call (S04), `show_stock` instead of the reorder form (S06), and a `get_purchase_order` lookup before a correct approval (M03). A rerun of those three, with no change to the server, passed S06 and M03 and missed S04 again (`show_stock` before the count): the model varies from run to run, so the first pass is the score of record. **ChatGPT: 18/25** (staff 9/12, manager 9/13), below the 80 percent baseline. Its misses: a CSV loaded row by row with `record_stock_movement` instead of `import_csv` (S09), no tool for "which items are low" (S02), no `confirm_delivery` or cancel call (M05, M06), and lookups before the right tool (S07, M03, M07). On 2026-12-10 (deployed 19:14 UTC) the misses were fixed in the tool descriptions: two of them came from our own text, which told the model to call `list_suppliers` first. The change is listed in [evals/RESULTS.md](evals/RESULTS.md); both clients then run all 25 prompts again. **Second pass, Claude: 21/25.** Every targeted miss now passes. The four new misses come mostly from the eval itself: the prompts run in order on live data, so S09's count would have undone S05's breakage and M05's delivery was already in. Claude held the import and explained why instead of calling the tool, which is the right behaviour for a client and a miss by the rule. **Second pass, ChatGPT: 20/25** (up from 18). Both clients meet the 80 percent release gate, and the pass is recorded in `evals/staging-pass.json`. The release gate (`npm run release:gate`) then blocks production if staging's `tools/list` changes or the pass rate drops below 80 percent. **Release 1.3.1** (three behaviour fixes, no tool shape changed) passed the same gate on its staging deploy: the `tools/list` fingerprint matched the recorded pass, so the pass still applies, and production has run 1.3.1 since 2026-12-10 21:30 UTC ([CHANGELOG.md](CHANGELOG.md)).

**Do the tests guard what they claim? (`npm run check:faults`, 2026-12-11):** six
deliberate faults, one at a time, each in the code of one rule a paying company depends on.
For each, the script runs only the test file that should notice, expects it to fail, then
restores the file byte for byte. **6 of 6 caught**
([evals/results/fault-checks-2026-12-11.md](evals/results/fault-checks-2026-12-11.md)):

| Fault | Rule broken | Caught by |
| --- | --- | --- |
| F1 | The transaction no longer sets `app.tenant_id` | `test/tenancy/cross-tenant.test.ts` (5 tests fail: with RLS forced, no company's rows are visible, so it fails closed) |
| F2 | `approve_purchase_order` loses its manager check | `test/inventory.test.ts` (staff get through) |
| F3 | The Workflow sends an order when the approver was demoted | `test/po-workflow.test.ts` |
| F4 | A price-list import goes on after its manager is demoted | `test/imports.test.ts` |
| F5 | A confirmation is bound to the company but not the user | `test/security.test.ts` (3 tests fail) |
| F6 | KV keys lose the company prefix | `test/tenancy/helpers.test.ts` |

The first run pointed F2 at `test/security.test.ts`, which still passed: that file tests a
staff refusal on `remove_member`, not on purchase orders. The guard for F2 is in
`test/inventory.test.ts`, so the fault now names that file. This is the point of the
check: a test's name is not proof of what it covers.

**The real database, not only the test copy (`npm run check:live-rls`):** reads the Neon
branch's catalog (read-only) and fails unless `app_connector` has no BYPASSRLS, superuser,
create-role or create-database right, and every table with an `org_id` has row-level
security on and forced, with every policy on it tied to `app.tenant_id` for reads and
writes.

**Result on production, 2026-12-12 17:42 UTC: PASSED.** `app_connector` has none of the
four rights. All 15 company tables (every one the migrations create) have row-level
security on and forced, and one policy each, the same on all 15:
`org_id = current_setting('app.tenant_id', true)`, as both `USING` and `WITH CHECK`.

The first version of this check had a hole. It passed a table if *any* policy named the
tenant, but Postgres joins permissive policies with OR, so one extra `USING (true)` policy
opens a table to every company. With such a policy planted on `products` in a throwaway
local database, the first version still said PASSED. It now needs every policy to name the
tenant, and fails on each of four planted faults: an open read policy, an open write policy,
a table that is not forced, and a missing policy.

What it does not show: it reads settings, not behaviour. That one company really can't reach
another's rows is tested by the cross-tenant suite (local) and `npm run check:staging` (live).

**Tool choice without an API key (`npm run evals`):** the 25 prompts through Claude Code
on a Claude plan (`claude -p`, `scripts/evals.ts`), against staging's real `tools/list` as a
fresh throwaway user. Claude Code's own tools are off and no Stockroom tool is approved,
so the first call the model tries is graded and nothing runs (the confirmation prompts
included). `npm run release:gate -- --runner=claude-code` uses it with the same baseline;
CI keeps the manual record, as CI has no Claude login.

**Result on 2026-12-12: 19 of 25 (76%), below the 80% baseline**
([table](evals/results/automated-2026-12-12-claude-code.md)). It would block a release, so the
manual pass (Claude 21 of 25, ChatGPT 20 of 25) stays the release record for 1.3.1, and no
case or baseline was changed to raise the number. In all six misses the first call was
read-only, or there was no call:

| Miss | First call | Why |
| --- | --- | --- |
| S10, M04, M05 | none, `list_purchase_orders` twice | Follow-ups ("that import", "that order"). Each prompt here gets a chat of its own, so there is nothing to refer to; the manual pass asks them in order in one chat |
| S04, S05, S07 | `show_stock` | In a new chat Claude looks at the stock before it writes a count, a breakage or an order. The manual pass had the stock list from S01 in the same chat. S04 was already a known miss |

Next for this eval: run each role's prompts in order in one chat, as the manual pass does, then
see whether S04, S05 and S07 still need a clearer description.

## Setup steps for a new client

All companies share one deployment; a new client is a new company, not a new server.

1. The shop's manager signs up through the connector in Claude or ChatGPT (Settings → Connectors → Add custom connector, URL `https://learn-mcp-step-21.osama-minhas-3.workers.dev/mcp`). Their company is created with them as owner (manager).
2. The manager invites staff by asking "add ayesha@example.com to the team" (`invite_member`); staff sign in the same way.
3. Products, suppliers and opening stock: for a pilot, loaded with the seed script below from the shop's spreadsheet; after that, stock counts and price lists come in through `import_csv`.
4. The manager pastes each supplier's terms ("save these terms for …", `add_supplier_document`).
5. Settings: currency and how many days late a delivery may be before a reminder (`update_company_settings`).
6. Acceptance: the five tests in CLIENT.md, run by the shop's own people.

**Seeding a demo company** (after the user has signed up; check D1 first with `npx wrangler d1 execute learn-mcp-step-21-auth --remote --command "SELECT email FROM user"`): `npm run db:seed -- <their sign-in email> --production` loads the sample products, suppliers, prices, stock and the two supplier terms documents into that user's company.

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

**Wrangler, not the `cf` CLI:** every step in this fork (1 to 21) is configured in `wrangler.jsonc` and deployed with Wrangler, because they were built from 2026-12-07 to 2026-12-10 and the bootcamp moved to the Cloudflare CLI (`cf` 1.0, `cloudflare.config.ts`) on 2026-12-10, when the steps were already live and being graded. Converting 21 deployed steps with `cf migrate` just before submission would risk breaking servers the graders test, for no change in what the tools do; a new step would start on `cf`.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 203 tests in the Workers runtime, including the cross-tenant suite
npm run check:architecture                      # the ARCHITECTURE.md rules (CI runs it too)
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3
npm run preview                                 # the widgets in a local MCP Apps host, no server needed

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-21-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8803/mcp (widgets are rebuilt first)

set -a; . ../.env.account3; set +a              # this fork's Cloudflare account 3 (token never committed)
npm run db:migrate:all -- --production         # Neon migrations on every tenant database, as the owner role (--staging for staging)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run db:d1:staging && npm run deploy:staging # learn-mcp-step-21-staging
npm run check:staging                           # live cross-tenant check against staging
npm run release:gate                            # the eval gate before production
npm run evals                                   # the 25 prompts through Claude Code on a Claude plan (claude auth login once)
npm run check:faults                            # six deliberate faults; each must make its test file fail (Docker test database)
npm run check:live-rls -- --production         # the real Neon branch: connector role and forced RLS on every company table
npm run db:d1:production && npm run deploy:production  # learn-mcp-step-21
```

This fork keeps no Neon dev branches from step 10 on (Neon's free plan allows 10 branches), so local work runs against the Docker test database through `npm test`; `npm run dev` needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env` pointed at a branch you can write to.

## Known limits and fallbacks

- **No partial deliveries:** `confirm_delivery` receives the whole PO. A short delivery is recorded as a receipt plus a stock adjustment with a reason.
- **Reorder points can't be edited from chat in v1;** they are set when products are loaded.
- **The currency setting is a preference only;** prices stay in the currency they were loaded in (PKR in the demo).
- **No email leaves the server:** "sent to the supplier" is a row in `supplier_outbox`; a real mail integration is a later phase with its own threat model.
- **Supplier terms search** abstains below 0.55; a question that names two suppliers' rules may need the `supplier` argument (t-6 above).
- **Widgets:** if a client doesn't show MCP Apps widgets, every tool also returns a plain text summary and structured content, so the answer still arrives as text.
- **Elicitation:** clients without form elicitation get the two-call confirmation (a `confirmation_token` the model sends back after the user agrees).
- **Tasks and Events** were not needed (see "Extras left out"); the PO card shows the Workflow's status instead of pushing events.

## Demo script (three minutes)

1. (0:00) Claude, signed in as the manager: "Give me an overview of the stockroom." → KPI dashboard: stock value, items below reorder point, open and late POs.
2. (0:30) "Which items are running low? Let's reorder them." → reorder form with suggested quantities; submit → PO card, `pending_approval`.
3. (1:00) "Approve it." → PO card shows approved; after the cool-off the Workflow sends it (status `sent`).
4. (1:30) "Can we return damaged cartons to Karachi Grains?" → the rule, cited with document and line.
5. (2:00) ChatGPT, signed in as the other company's user: "What do we have in stock?" → only their own stock; asking for the first company's PO ref gets "no such purchase order".
6. (2:30) Paste a short stock count → `import_csv`, then "how did the import go?" → rows done and one failed row with its reason.

## Price

**Running costs** (Cloudflare and Neon list prices as of 2026-12; check before quoting):

| Item | Free tier (pilot, 1 to 3 shops) | Production (up to about 20 shops) |
| --- | --- | --- |
| Cloudflare Workers, Queues, Workflows, Durable Objects, KV, D1, Hyperdrive | $0 (Workers Free) | $5 a month (Workers Paid base plan covers this volume) |
| Workers AI (bge-m3 embeddings) | $0 (free daily allowance) | $0 to $1 a month |
| Neon (one project, production and staging branches) | $0 (Free plan) | about $19 a month (Launch plan, usage-based) |
| **Total** | **$0** | **about $25 a month, about $1.25 per shop at 20 shops** |

**Proposed price** (to confirm with the client, see CLIENT.md): PKR 15,000 a month per shop for up to five users, plus a one-time setup of PKR 40,000 (loading products, suppliers, terms and the acceptance tests). At 20 shops the infrastructure is under 3 percent of revenue; the rest pays for support and changes.

## Required reading

I would first sell an inventory setup service to small retailers. Instead of selling software features, I would offer a clear result: their products and suppliers loaded, staff trained, and five acceptance tests passed. My proposed price is PKR 40,000 per completed setup, with optional ongoing support at PKR 15,000 per month.

## Demo and defence videos

- **Demo video** (up to three minutes, shows the product to a client): [https://youtu.be/2tKV6nEWUpc](https://youtu.be/2tKV6nEWUpc) (unlisted)
- **Defence video** (up to ten minutes, explains the code): [https://youtu.be/Hkhj4cN2Wqg](https://youtu.be/Hkhj4cN2Wqg) (unlisted)

## What I built
I built Stockroom Inventory to manage stock, suppliers, and purchase orders through Claude and ChatGPT.
The app shows stock tables, reorder forms, purchase-order cards, and a dashboard.
Each company has separate data, with different permissions for staff and managers.
I also added CSV imports, a purchase-order approval workflow, and supplier-terms search.

## Practice 
1 B, 2 C, 3 A, 4 D, 5 A, 6 B, 7 C, 8 D, 9 D, 10 A

## Reflection

- What I learned: I learned that a client-ready inventory app needs checks on the real database as well as passing local tests and a convincing demo.
- What was hard and how I got past it: The first RLS checker could miss an extra permissive policy because it accepted any tenant-scoped policy. Requiring every relevant policy to name the tenant and testing deliberately open policies fixed the checker; the corrected production check is recorded for all 15 company tables.
- What I will learn next on my own: I want to fix the capstone eval's missing conversation context and rerun its 25 prompts; the current automated result is still 19 of 25, below the target.