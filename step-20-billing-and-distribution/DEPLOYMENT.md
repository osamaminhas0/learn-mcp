# Deployment (step 20)

> **Step 20 runs on a third Cloudflare account** (subdomain `osama-minhas-3`, the learner's choice, so steps 1 to 19 on accounts 1 and 2 stay untouched while they are graded). Everything is step 20's own: Worker, D1, KV, queues, Workflow, secrets, four Hyperdrive configs and its own Neon branches `step-20` and `step-20-staging` (branched from step 18's), so the billing migration (0015) touches no earlier step.

Three environments of one server. Each has its own sign-in database, cache, queues,
Workflow, Durable Objects, Neon branches and secrets, so nothing (no company, user,
order, setting, token or key) is shared between them. The release path through them is
in [RELEASE.md](RELEASE.md).

| | dev | staging | production |
| --- | --- | --- | --- |
| Where | your machine | Cloudflare account 3 | Cloudflare account 3 |
| Run or deploy | `npm run dev` (port 8803) | `npm run deploy:staging` | `npm run deploy:production` (CI: after approval) |
| Worker | local (`wrangler dev`) | `learn-mcp-step-20-staging` | `learn-mcp-step-20` |
| `/mcp` | `http://localhost:8803/mcp` | `https://learn-mcp-step-20-staging.osama-minhas-3.workers.dev/mcp` | `https://learn-mcp-step-20.osama-minhas-3.workers.dev/mcp` |
| Config | top level of `wrangler.jsonc` + `.dev.vars` | `env.staging` in `wrangler.jsonc` | top level of `wrangler.jsonc` |
| D1 (sign-in) | local simulation | `learn-mcp-step-20-staging-auth` | `learn-mcp-step-20-auth` |
| KV (tenant cache) | local simulation | `learn-mcp-step-20-staging-tenant` | `learn-mcp-step-20-tenant` |
| Queues | local simulation | `learn-mcp-step-20-staging-order-imports`, `-events` and their `-dlq` | `learn-mcp-step-20-order-imports`, `-events` and their `-dlq` |
| Workflow | local simulation | `learn-mcp-step-20-staging-sales-report` | `learn-mcp-step-20-sales-report` |
| Durable Objects | local simulation | `UserState` in the staging Worker | `UserState` in the production Worker |
| Neon, shared tier | Docker `learn-mcp-test-pg` (tests) | branch `step-20-staging` of `learn-mcp-17-20` | branch `step-20` of `learn-mcp-17-20` |
| Neon, dedicated tier | Docker (tests) | branch `step-20-staging` of `stockroom-enterprise-17-20` | branch `step-20` of `stockroom-enterprise-17-20` |
| Hyperdrive (caching off) | `.env` local strings | `learn-mcp-step-20-staging`, `learn-mcp-step-20-staging-enterprise` | `learn-mcp-step-20`, `learn-mcp-step-20-enterprise` |
| Secrets | `.dev.vars` (git-ignored) | Wrangler secrets `--env staging` | Wrangler secrets |

**Why the staging branches start empty.** Production's `step-18` branches were made from
step 17's, so production keeps the schema and the demo data its companies were seeded
with. Staging's `step-18-staging` branches were made from the empty `main` branch and
migrated (all 14 migrations), so staging has no production company, order or setting in
it: testers sign up there and get companies of their own. A staging token is refused by
production (another issuer, audience and signing secret), which `npm run check:staging`
proves on every release.

**Why every binding is repeated in `env.staging`.** Wrangler doesn't inherit bindings or
vars into an environment. Repeating them all means a binding missing from staging is
missing (and fails loudly), never silently pointed at production's resource.

## Domain

The production server stays on its `workers.dev` address: Stockroom has no domain of its
own for this bootcamp, and a domain only for the exercise would cost money and add a DNS
setup that would outlive the bootcamp. Moving to a custom domain later is a config
change, plus one thing clients notice:

1. Add the domain to the Cloudflare account, then a route for the Worker:
   `"routes": [{ "pattern": "mcp.stockroom.example", "custom_domain": true }]`.
2. Set `BETTER_AUTH_URL` to `https://mcp.stockroom.example`. The issuer and the token
   audience (`<BETTER_AUTH_URL>/mcp`) change with it, so every existing token stops
   working: clients must reconnect once. Announce it before the switch.
3. Update the connector URL in each client, the test plan and the eval scripts.

## Secrets and configuration

| Name | Kind | Where it lives | Notes |
| --- | --- | --- | --- |
| `BETTER_AUTH_SECRET` | secret | Wrangler secret per environment; `.dev.vars` locally | signs sessions and tokens; different in each environment |
| `CONFIRM_SECRET` | secret | same | seals confirmation tokens (step 16); different in each environment |
| `BETTER_AUTH_URL`, `EMBEDDER`, `REPORT_PUBLISH_DELAY`, `EVENTS_POLL_MS` | vars | `wrangler.jsonc` (per environment) | not secret |
| Neon owner strings (`DATABASE_URL_STAGING`, `DATABASE_URL_PRODUCTION`, `ENTERPRISE_...`) | secret | git-ignored `.env` only | migrations and seed scripts; the Worker never has them |
| Neon connector password | secret | inside each Hyperdrive config | set by `npm run db:connector-password -- --staging` or `--production`, then given to `wrangler hyperdrive create`, then removed from `.env` |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | CI secrets | GitHub repo secrets | a token scoped to editing Workers on this account only |
| `ANTHROPIC_API_KEY` | CI secret, optional | GitHub repo secret, or `.env` | an eval-workspace key for the automated eval gate |

Nothing in this list is committed. `.dev.vars.example` and `.env.example` hold
placeholders only.

## Scripts per environment

The npm `db:*`, seed and embed scripts take `--staging` or `--production` (default: dev).

```bash
npm run db:migrate:all -- --staging          # Neon, both tiers, staging branches
npm run db:d1:staging                        # D1 sign-in migrations
npm run db:seed -- you@example.com --staging # demo data for your staging company
npm run embed -- --staging                   # passages and embeddings
npm run check:staging                        # live cross-tenant check
npm run release:gate                         # the eval gate
```

## CI/CD setup (one time, by the repo owner)

`.github/workflows/step-20.yml` runs the tests on every push. The deploy jobs run only on
`main` and only after this setup:

1. **Secrets** (repo **Settings → Secrets and variables → Actions**):
   `CLOUDFLARE_API_TOKEN`, a new token from the Cloudflare dashboard with the template
   **Edit Cloudflare Workers**, limited to this account; `CLOUDFLARE_ACCOUNT_ID`.
   Optional: `ANTHROPIC_API_KEY`.
2. **Environments** (**Settings → Environments**): `staging`, and `production` with
   **Required reviewers** set to you. That review is the manual approval.
3. **Variable** `DEPLOY_ENABLED` = `true`. Without it the deploy jobs are skipped, and a
   push only runs the tests.
