# Release checklist and rollback (step 21: Stockroom Inventory)

How a change to Stockroom Inventory gets from a branch to the shops that use it, and
how it is taken back when something goes wrong. It is the step 18 release path, applied
to this product: `.github/workflows/step-21.yml` runs sections 2 to 5 by itself on every
push to `main` (once the repo has the deploy secrets and `DEPLOY_ENABLED`), and the same
commands work by hand from a laptop, which is how 1.3.0 and 1.3.1 reached production on 2026-12-10.

| Environment | Worker | `/mcp` | Neon branch (via Hyperdrive) |
| --- | --- | --- | --- |
| Staging | `learn-mcp-step-21-staging` | https://learn-mcp-step-21-staging.osama-minhas-3.workers.dev/mcp | `stockroom-inventory` / `staging` |
| Production | `learn-mcp-step-21` | https://learn-mcp-step-21.osama-minhas-3.workers.dev/mcp | `stockroom-inventory` / `production` |

Each environment has its own D1 sign-in database, KV namespace, import queue and
dead-letter queue, PO approval Workflow, Hyperdrive config and secrets
(`wrangler.jsonc`, `env.staging`). A staging token is refused by production, and the
cross-tenant check proves it (section 4).

## 1. Before you merge

- [ ] **Version:** bump `RELEASE` in `src/release.ts` and add a [CHANGELOG.md](CHANGELOG.md)
      entry: what changed, for whom, and whether a shop must do anything.
- [ ] **No breaking change without a transition:** a renamed or removed tool, argument or
      output field keeps working beside the new one for one release. Saved prompts and
      the widgets read those names.
- [ ] **Migrations only add** (a table, a nullable column, an index, a view). A
      destructive change is split: add now, remove in a later release. That is what
      makes a code rollback safe (section 7). Neon migrations run by hand, staging
      first: `npm run db:migrate:all -- --staging`, then `-- --production` just before
      section 6.
- [ ] **Secrets:** a new secret is set in BOTH environments with different values
      (`npx wrangler secret put NAME --env staging`, then without `--env`), typed at the
      prompt in your own terminal. Never in `wrangler.jsonc`, `.dev.vars.example` or a commit.
- [ ] Locally: `npm run check:architecture`, `npm run typecheck` and `npm test` pass
      (the cross-tenant suite is part of `npm test`).

## 2. Tests (CI, every push)

The `test` job: architecture check (rules R1 to R7 in [ARCHITECTURE.md](ARCHITECTURE.md)),
typecheck, the whole suite **including the cross-tenant suite**
(`test/tenancy/cross-tenant.test.ts`) against a real Postgres with forced row-level
security, and the supplier-terms retrieval question set with the offline embedder
(`npm run eval:retrieval -- --test`). A red job stops the release here.

## 3. Staging (CI, push to `main`)

`deploy-staging` applies the D1 sign-in migrations, then deploys the staging Worker
with the commit in the version message, so `wrangler deployments list --env staging`
names it. By hand: `npm run db:d1:staging && npm run deploy:staging`.

## 4. Cross-tenant check on staging (CI)

`check-staging` runs `npm run check:staging` against the **deployed** staging Worker:
two brand-new users in two companies, and B must see none of A's settings, members,
audit entries, import, purchase orders or stock, a replayed confirmation token must be
refused, production must refuse a staging token, and both must refuse no token. Any
FAIL blocks the release. Last run 2026-12-10 at about 21:30 UTC, on 1.3.1: 16 of 16 PASS, by hand and again in
CI ([`check-staging` in run 48652830326](https://github.com/osamaminhas0/learn-mcp/actions/runs/48652830326), green). On
2026-12-10, with `--self-test` (B is secretly A), 6 checks FAILED, as they must, so the
check can see a leak.

## 5. Eval gate (CI)

`release-gate` runs `npm run release:gate`. The 25 prompts of
[evals/MANUAL-PASS.md](evals/MANUAL-PASS.md) are run by hand in Claude and in ChatGPT
and recorded with `npm run release:gate -- --record claude=N/25 chatgpt=N/25`. The gate
then checks that each client's pass rate is at least the baseline in
`evals/release-baseline.json` (0.8, that is 20 of 25), and that staging's `tools/list`
still has the fingerprint it had when the pass was recorded. A changed tool name,
description, schema or widget link changes the fingerprint and blocks the release until
the pass is run again. Recorded pass (`evals/staging-pass.json`): Claude 21/25, ChatGPT
20/25; details in [evals/RESULTS.md](evals/RESULTS.md).

A lower baseline is never an edit in the pipeline: it is a reviewed commit to the
baseline file, with the reason.

## 6. Production (manual approval)

`deploy-production` waits for a required reviewer on the GitHub `production`
environment, applies the D1 migrations, deploys, and smoke-tests that `/mcp` answers 401
without a token. For a risky change (a new Workflow step, a change to how stock is
counted), release gradually by hand instead:

```bash
npm run predeploy
npx wrangler versions upload --message "1.4.0: what changed"          # uploads, no traffic yet
npx wrangler versions deploy <new>@10% <current>@90% --message "1.4.0 canary 10%" -y
# watch for 15 to 60 minutes (section 8), then:
npx wrangler versions deploy <new>@100% --message "1.4.0 to 100%" -y
```

`npx wrangler deployments status` shows the split, and the `X-Stockroom-Release` header
of any response (`1.3.1; version=<Worker version ID>`) shows which version answered.

## 7. Roll back (one step, under a minute)

```bash
npx wrangler deployments list                       # add --env staging for staging
npx wrangler rollback <last-good-version-id> --message "why" -y
```

Then confirm: `curl -si -X POST https://learn-mcp-step-21.osama-minhas-3.workers.dev/mcp`
answers 401 and its `X-Stockroom-Release` header names the old version. Fix the bug
through sections 1 to 6, and say in the changelog what happened.

**What a rollback does and doesn't undo.** It swaps the code, not the data. It is safe
here because migrations only add, stock is append-only (`stock_movements`) and a
purchase order's status is append-only (`purchase_order_events`), so the old code reads
the new rows correctly. It does not undo a Neon or D1 migration, a secret or a KV value:
a release that needs one of those undone needs a forward fix. Cloudflare refuses a
rollback across a Durable Object migration, so a release that adds one (the
`UserState` rate limiter is the only one) is released with extra care. A PO Workflow run
that started on the new version keeps running on the code it started with; its steps
re-read the order and the approver's role from the database, so a rollback doesn't
leave it acting on stale state.

**Practised:** the same commands were run end to end on this server's predecessor in
step 18 (2026-12-09: canary at 10 percent, 100 percent, rollback in about 6 seconds,
roll forward), recorded in
[step 18's RELEASE.md](../step-18-deploy-and-test/RELEASE.md#practice-rollback-2026-12-09-release-110).
The deployments behind this step are listed by `npx wrangler deployments list` (staging:
1.3.0 first deployed 2026-12-10 13:13 UTC, the eval fixes at 19:14 UTC; 1.3.1 to staging
and then production at about 21:30 UTC the same day, Worker versions `b9be7400` and
`0d3e64f6`, see [CHANGELOG.md](CHANGELOG.md)).

## 8. Watch it (the first hour)

In **Workers & Pages → learn-mcp-step-21 → Observability** (see [OBSERVABILITY.md](OBSERVABILITY.md)):

| Watch | Where | Roll back when |
| --- | --- | --- |
| Errors | Logs: `event = "tool_call"` with `outcome` `"error"` or `"threw"`, grouped by `version` | the new version errors more than the old one did |
| One tool breaking | Logs: `tool_call` grouped by `tool` and `outcome`, filtered by `version` | any tool's error rate jumps |
| Latency | Logs: `ms` by `tool`; Traces: slow `mcp.tool` spans and their `neon.transaction` children | p95 clearly above the previous version |
| Purchase orders | Dashboard **Workflows → learn-mcp-step-21-po-approval**; logs `po_send`, `po_reminder`, `po_run_end`, `po_run_start_failed` | runs erroring, or approved orders not reaching `sent` |
| Imports | Dashboard **Queues**; logs `import_batch_retry`, `import_dead_letter`, `import_message_rejected` | messages piling up in `learn-mcp-step-21-imports-dlq` |
| Sign-in | Requests to `/api/auth/*` and the count of 401s | shops can't connect (a sudden rise in 401s) |
| Tenancy | Logs: `forbidden` outcomes by `org` | anything that looks like one company reaching another's data |

## 9. After the release

- [ ] Run the five acceptance tests in [CLIENT.md](CLIENT.md) against production.
- [ ] `npm run release:gate -- --accept`: the baseline rises to this release's pass rate.
- [ ] Note the release, its Worker version IDs and anything odd in `NOTES.md` and the changelog.
