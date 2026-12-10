# Architecture: the boundaries of Stockroom Inventory (step 21)

Coding agents write most of this server's code, and nobody reads every line. So
the shape of the server is governed by these rules instead, and
`scripts/check-architecture.sh` fails any change that crosses one. CI runs the
check on every push, next to the tests (`.github/workflows/step-21.yml`).

Run it locally with:

```bash
npm run check:architecture
```

## How the server is laid out

| Layer | Files | What it may do |
| --- | --- | --- |
| Entry | `src/index.ts` | Routes `/mcp`, OAuth, the import queue consumers and exports the PO Workflow; nothing else |
| Auth | `src/auth.ts`, `src/auth-config.ts`, `src/cimd-fetch.ts` | Better Auth and D1; verifies the token |
| Tenant | `src/tenant.ts` | Resolves company, user and role once per request, re-reads a role for background work (`currentRole`); builds every `org:...` name |
| Database | `src/db.ts` | The only file that opens a Neon connection, a transaction, or sets `app.tenant_id` |
| Per-user state | `src/user-state.ts` | The only file that turns a name into a Durable Object ID |
| Server and tools | `src/server.ts` and the feature modules (`inventory.ts`, `purchase-orders.ts`, `dashboard.ts`, `imports.ts`, `supplier-terms.ts`, `settings.ts`, `members.ts`, `audit.ts`) | Register tools and call `forTenant(...)`; never the driver |
| Background work | `src/po-workflow.ts` (the PO approval Workflow), the consumers in `src/imports.ts` | Act only through the feature modules, re-checking the starter's role before each write |
| Search | `src/embed.ts` (no Workers-only imports, shared with the scripts), `src/supplier-terms.ts` | Embeddings and the cited, abstaining search |
| Observability | `src/log.ts`, `src/trace.ts` | One structured log line per tool call; spans |
| Widgets | `widgets/` | Browser code in the host's iframe, bundled into `ui://` pages; outside the server |

## The rules

Each rule was proposed from what the code already did and decided by the owner of
this fork on 2026-12-09 and carried into the capstone. Step 20 (2026-12-10) widened
R4 to the two Stripe secrets; the capstone has no billing, so the Stripe code went
first and the R4 line for it was removed after, on 2026-12-10.

| Rule | The boundary | Allowed only in | Checked by |
| --- | --- | --- | --- |
| **R1** | Only the database module imports the database driver (`pg`) as a value or creates a `Client`. Type-only imports are fine, they vanish at build time | `src/db.ts` | the check |
| **R2** | Only the database module starts a transaction or sets the tenant (`set_config`, `BEGIN`) | `src/db.ts` | the check |
| **R3** | Only the tenant module builds `org:...` names (KV keys, Durable Object names, log and cache keys), and only the per-user state module turns a name into a Durable Object ID (`idFromName`, `getByName`, `newUniqueId`) | `src/tenant.ts`, `src/user-state.ts` | the check |
| **R4** | Each secret is read in one file: `BETTER_AUTH_SECRET` in `src/auth.ts`, `CONFIRM_SECRET` in `src/server.ts`. No connection string (`postgres://`) appears anywhere in the code; the Worker reaches Neon only through Hyperdrive | those two files | the check |
| **R5** | No tool input has a company or user ID field (`orgId`, `userId`, `companyId`, ...). The company and user come only from the verified token | nowhere | the check (source) and `test/architecture.test.ts` (the real `tools/list` schemas, at any depth) |
| **R6** | Widgets are browser code outside the server: they import only React, the MCP Apps SDK and `widgets/shared/`. Never `src/`, `pg` or `cloudflare:workers` | `widgets/` | the check |
| **R7** | Logs are structured: every `console` call in `src/` logs `JSON.stringify({...})`, so Workers Logs can filter on its fields | everywhere in `src/` | the check; what goes *in* a log (no arguments, emails or tokens) is tested in `test/observability.test.ts` and `test/security.test.ts` |

## What the check cannot catch

A text search sees spelling, not meaning. It misses aliases and indirection (a
re-exported `Client`, a string built in pieces), SQL that is wrong but runs inside
`forTenant` (row-level security is the wall there), a new field name that still
means "company", and anything in `scripts/` and `test/`, which never run in the
Worker. The tests, row-level security and a human review cover those. The check
is a floor, not a proof.

## Changing a rule

- A rule and the code it governs never change in the same commit. First a commit
  that changes this file and the check, reviewed on its own; then the code.
- An agent may propose a rule change, with the reason. The owner decides.
- If the check fails on code nobody meant to change, decide first whether the rule
  or the code is wrong. Don't edit the check to make it pass.

## Proof that it blocks

On 2026-12-09 (step 17) a direct driver import was added on purpose to the top of
`src/orders.ts` (a tool module), the check was run, and the edit was undone
without committing. The check printed:

```text
FAIL [R1 only db.ts imports the database driver] src/orders.ts:1: import { Client } from "pg"; // DELIBERATE VIOLATION for the step 17 demo, undone right after
FAIL [R1 only db.ts opens a database connection] src/orders.ts:2: export const bypass = () => new Client({});

Architecture check FAILED: 2 crossing(s). See ARCHITECTURE.md. Fix the code, or change the rule in its own reviewed commit.
exit=1
```

Repeated for the capstone on 2026-12-10, on `src/inventory.ts`, and undone the
same way (the file was restored from a copy and the check passed again):

```text
FAIL [R1 only db.ts imports the database driver] src/inventory.ts:1: import { Client } from "pg"; // DELIBERATE VIOLATION for the step 21 proof, undone right after
FAIL [R1 only db.ts opens a database connection] src/inventory.ts:2: export const bypass = () => new Client({});
Architecture check FAILED: 2 crossing(s). See ARCHITECTURE.md. Fix the code, or change the rule in its own reviewed commit.
exit=1
```
