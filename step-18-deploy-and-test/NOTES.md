https://learn-mcp-step-18.osama-minhas-2.workers.dev/mcp

# Step 18 notes: deploying and testing

Staging: `https://learn-mcp-step-18-staging.osama-minhas-2.workers.dev/mcp`

## What I built

- **Three environments** of the step 17 server ([DEPLOYMENT.md](DEPLOYMENT.md)): dev on my
  machine, **staging** (`learn-mcp-step-18-staging`, `env.staging` in `wrangler.jsonc`)
  and **production** (`learn-mcp-step-18`). Each has its own D1, KV, queues, Workflow,
  Durable Objects, Hyperdrive configs, Neon branches and secrets. Staging's Neon
  branches were made empty from `main` and migrated, so no production data is in it.
- **Per-environment scripts:** `deploy:staging`, `deploy:production`, `db:d1:staging`,
  `db:d1:production`, and `--staging` / `--production` on every migration, seed and
  embed script.
- **CI/CD** (`.github/workflows/step-18.yml`): tests on every push; on `main`, deploy to
  staging, then the **live cross-tenant check on staging**, then the **eval gate**, then
  production after a **manual approval** (a required reviewer on the GitHub
  `production` environment).
- **Live cross-tenant check** (`npm run check:staging`, `scripts/staging-check.ts`): two
  brand-new companies on the deployed staging Worker; B must see none of A's settings,
  members, audit entries, report or confirmation token, and production must refuse a
  staging token. `--self-test` (B is secretly A) makes 6 checks fail, so the checks can
  catch a leak.
- **Eval gate** (`npm run release:gate`, `scripts/release-gate.ts`): with an API key it
  runs the step 17 eval set against staging; without one it accepts a recorded manual
  pass only if it meets the baseline in both clients AND staging's `tools/list`
  fingerprint is unchanged since the pass. Blocks were shown on purpose (below).
- **Release identity:** every response has `X-Stockroom-Release: 1.1.0; version=<id>`,
  and every `tool_call` log line has `release` and `version` (`src/release.ts`), so a
  rollback is visible in one header and one log filter.
- **Release checklist** ([RELEASE.md](RELEASE.md)) with versioning, changelog
  ([CHANGELOG.md](CHANGELOG.md)), gradual rollout, rollback and what to watch;
  **cross-client test plan** ([TEST-PLAN.md](TEST-PLAN.md)) covering all 32 tools and 4
  widgets in claude.ai, Claude Desktop and ChatGPT.
- **Custom domain:** not used; the server stays on `workers.dev`. The reason and the
  steps to move (including that clients must reconnect, because the token audience
  changes) are in DEPLOYMENT.md.

## Tests

- 335 tests in 22 files pass locally (Docker Postgres), including the cross-tenant suite.
  New: the release header on every response, the release fields in the log line.
- Architecture check R1 to R7 passes; typecheck passes; retrieval set at its baseline.
- Fixed a flaky test: the data-matrix WITH CHECK loop timed out at 5 seconds under a full
  parallel run (it passed alone); it now has 30 seconds.

## Release 1.1.0 (2026-12-09)

Released by hand, before CI was set up, following RELEASE.md:

1. `npm run check:staging` on staging: **15 of 15 PASS**. Self-test: 6 FAIL as expected.
2. `npm run release:gate`: **PASSED** (manual mode). The record (`evals/staging-pass.json`)
   carries over step 17's final manual pass, 30/30 in Claude and 30/30 in ChatGPT,
   because step 18 changed no tool, description, schema, widget or skill (diff of `src/`,
   `widgets/`, `skills/` and the eval cases against step 17; staging's `tools/list`
   fingerprint `6a46bb0ca005`, 32 tools). The gate was shown blocking twice: a changed
   fingerprint, and ChatGPT at 25/30. Both exit 1.
3. Gradual rollout and the **practice rollback** (table in RELEASE.md):
   10 percent canary (2 of 40 sampled requests on 1.1.0), 100 percent, rollback to the
   previous version in about 6 seconds (10 of 10 on the old version, still 401 without a
   token), and roll forward (10 of 10 on 1.1.0).
4. Baseline raised to 100 percent (`npm run release:gate -- --accept`).


## Release 1.1.1 (2026-12-09): a real incident

During the test plan, production answered "Bad Gateway": the free plan's daily KV write
limit ran out and the tenant cache write threw on every call. Fixed in 1.1.1 (cache writes
are best effort and logged), with a regression test, released through staging, the
isolation check (15/15 with the limit still exhausted) and the gate. Details in RELEASE.md.

## Resources

| Resource | Staging | Production |
| --- | --- | --- |
| Worker | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| D1 | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` |
| KV | `learn-mcp-step-18-staging-tenant` | `learn-mcp-step-18-tenant` |
| Queues | `learn-mcp-step-18-staging-order-imports`, `-events`, both `-dlq` | `learn-mcp-step-18-order-imports`, `-events`, both `-dlq` |
| Workflow | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Neon | `step-18-staging` in `learn-mcp-17-20` and `stockroom-enterprise-17-20` (from `main`, 14 migrations) | `step-18` in both (from `step-17`) |
| Hyperdrive | `learn-mcp-step-18-staging`, `-staging-enterprise` | `learn-mcp-step-18`, `-enterprise` |
| Secrets | own `BETTER_AUTH_SECRET`, `CONFIRM_SECRET` | own, different values |

All on Cloudflare account 2. Account 2's Hyperdrive use is now 8 of 10.

## Users and data

Both signed up on **production** (checked in D1 `learn-mcp-step-18-auth`), then seeded:

| Client | User | Company | Tier | Data |
| --- | --- | --- | --- | --- |
| Claude | `osama.minhas333@gmail.com` | Osama Minhas's company | shared (`HYPERDRIVE`) | 141 orders, 3 policy documents, 12 products embedded |
| ChatGPT | `armanbusinesses9@gmail.com` | Arman Businesses's company | dedicated (`HYPERDRIVE_ENTERPRISE`) | 141 orders, 3 policy documents, 12 products embedded |

Run in `step-18-deploy-and-test` with `../.env.account2` loaded:

1. `npm run db:seed -- osama.minhas333@gmail.com --production`
2. `npm run db:make-dedicated -- armanbusinesses9@gmail.com "Arman Businesses's company" --production`
3. `npm run embed -- --production`

CI: the D1 migration steps of the pipeline were checked with the CI credentials against both environments ("No migrations to apply").

## Results

_To do after the test plan run: the cross-client results and screenshots._

## Defence video

Pending: step 18 is a milestone. Recorded at the end, with its link added here.

## Practice

## Reflection
