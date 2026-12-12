# Release checklist (step 20)

How a change gets from a branch to Stockroom's paying customers, and how it is taken
back when something goes wrong. The pipeline in `.github/workflows/step-20.yml` runs
steps 2 to 6 by itself on every push to `main`; the same commands work by hand from a
laptop when CI is not set up (the first release, 1.1.0, was made this way).

Environments and their resources are described in [DEPLOYMENT.md](DEPLOYMENT.md).

## 1. Before you merge

- [ ] **Version:** bump `RELEASE` in `src/release.ts` (major, minor or patch, see
      [CHANGELOG.md](CHANGELOG.md)) and add the changelog entry: what changed, for whom,
      and whether any client must act.
- [ ] **No breaking change without a transition:** a renamed or removed tool, argument or
      output field keeps working beside the new one for a release (deprecation policy in
      the changelog). Saved prompts and client code read those names.
- [ ] **Migrations:** new Neon migrations only add (a table, a nullable column, an index);
      a destructive one is split into add now, remove in a later release. D1 migrations
      run in CI before each deploy; Neon migrations run by hand, staging first:
      `npm run db:migrate:all -- --staging`, then `-- --production` just before step 6.
- [ ] **Secrets:** a new secret is set in BOTH environments with different values
      (`npx wrangler secret put NAME --env staging`, then without `--env`). Never in
      `wrangler.jsonc`, `.dev.vars.example` or a commit.
- [ ] The tests, typecheck and architecture check pass locally (`npm test`).

## 2. Tests (CI, every push)

The `test` job: architecture check, typecheck, the full suite **including the
cross-tenant suite**, and the retrieval question set. A red job stops here.

## 3. Staging (CI, push to main)

`deploy-staging` applies the D1 migrations and deploys `learn-mcp-step-20-staging` with
the commit in the version message. By hand: `npm run db:d1:staging && npm run deploy:staging`.

## 4. Cross-tenant check on staging (CI)

`check-staging` runs `npm run check:staging`: two brand-new users in two companies on the
deployed staging Worker, and B must see none of A's settings, members, audit entries,
report or confirmation token; production must refuse a staging token. Any FAIL blocks the
release. (`npm run check:staging -- --self-test` shows the checks failing when "B" is A.)

## 5. Eval gate (CI)

`release-gate` runs `npm run release:gate`:

- with `ANTHROPIC_API_KEY` (an eval-workspace key, as a CI secret): the step 17 eval set
  against staging, blocked if the tool-choice pass rate is below
  `evals/release-baseline.json`;
- by hand, without an API key: `npm run release:gate -- --runner=claude-code` runs the
  same eval set against staging through Claude Code on a Claude plan (`claude auth login`
  once), with the same baseline. It needs the eval user's company seeded on staging once
  (`npm run db:seed -- eval-bot@stockroom-evals.example --staging`). CI has no Claude
  login, so CI uses the next rule;
- without either: the recorded manual pass (`evals/staging-pass.json`) must meet the baseline
  in Claude AND in ChatGPT, and staging's `tools/list` must still have the fingerprint it
  had when the pass was run. A changed tool, description, schema or widget link blocks the
  release until the 31 prompts in `evals/MANUAL-PASS.md` are run again on staging and
  recorded: `npm run release:gate -- --record claude=N/31 chatgpt=N/31`.

If a drop is a real regression, fix it (usually the description) and start again. If the
team decides a lower baseline is right, that is a reviewed commit to the baseline file,
never an edit in the pipeline.

## 6. Production, gradually (manual approval)

`deploy-production` waits for a required reviewer on the GitHub `production` environment,
then deploys. For a risky change, release it gradually by hand instead:

```bash
npm run predeploy
npx wrangler versions upload --message "1.2.0: what changed"        # uploads, routes no traffic
npx wrangler versions deploy <new>@10% <current>@90% --message "1.2.0 canary 10%" -y
# watch for 15 to 60 minutes (section 7), then:
npx wrangler versions deploy <new>@100% --message "1.2.0 to 100%" -y
```

`npx wrangler deployments status` shows the split; the `X-Stockroom-Release` header of
any response shows which version answered it.

## 7. Watch it (the first hour)

In **Workers & Pages → learn-mcp-step-20 → Observability** (see [OBSERVABILITY.md](OBSERVABILITY.md)):

| Watch | Where | Roll back when |
| --- | --- | --- |
| Error rate | Metrics: requests and errors; Logs: `outcome = "error"` or `"threw"`, grouped by `version` | the new `version` errors more than the old one did |
| One tool breaking | Logs: `event = "tool_call"`, group by `tool` and `outcome`, filter `version` | any tool's error rate jumps |
| Latency | Logs: `ms` by `tool`; Traces: slow `mcp.tool` spans and their `neon.*` children | p95 clearly above the previous version |
| Background work | Queues and Workflows dashboards; logs `import_dead_letter`, `import_batch_retry`, `events_dead_letter`, `event_relay_failed`, `report_publish_check` | messages piling up in a DLQ, Workflow runs erroring |
| Sign-in | Logs on `/api/auth/*` and 401 counts | users can't connect (a sudden rise in 401s) |
| Tenancy | Logs: `forbidden` outcomes by `org` | anything that looks like a cross-company access |

The `release` and `version` fields on every `tool_call` line are what make "the new
version is worse" a filter instead of a guess.

## 8. Roll back (one step, under a minute)

```bash
npx wrangler deployments list                     # find the last good version ID
npx wrangler rollback <last-good-version> --message "why" -y
```

Then confirm: `curl -si -X POST https://learn-mcp-step-20.osama-minhas-3.workers.dev/mcp`
answers 401 and its `X-Stockroom-Release` header names the old version. Fix the bug
through the pipeline (sections 1 to 6), and say in the changelog what happened.

A rollback swaps the code, not the data: it is safe because migrations only add (section
1). It does not undo a Neon migration, a D1 migration, a secret or a KV value; a release
that needs one of those undone needs a forward fix. Cloudflare refuses a rollback across a
Durable Object migration, so a release that adds one is released with extra care.

## 9. After the release

- [ ] Run the cross-client test plan ([TEST-PLAN.md](TEST-PLAN.md)) in Claude and ChatGPT
      against production.
- [ ] `npm run release:gate -- --accept`: the baseline rises to this release's pass rate.
- [ ] Tag the commit, and note the release, its versions and anything odd in `NOTES.md`.

## Release history

The practice canary and rollback (release 1.1.0) and the production incident of
2026-12-09 (fixed in 1.1.1) happened in step 18, so they are recorded once, in
[step 18's RELEASE.md](../step-18-deploy-and-test/RELEASE.md), and not copied here.

**This step's release (1.3.0, 2026-12-10):** deployed by hand, staging first, then
`npm run check:staging` on the deployed staging Worker (it passed), then production. It
did not go through the CI eval gate: `evals/staging-pass.json` is still step 18's
recorded manual pass, and this release added `get_my_plan`, `upgrade_plan` and an optional `confirmation_token` argument, so staging's
`tools/list` no longer has the recorded fingerprint and `npm run release:gate` blocks
until the 30 prompts in [evals/MANUAL-PASS.md](evals/MANUAL-PASS.md) are run again on
this step's staging and recorded. The new tools were tried in both clients instead (see
the Results in [NOTES.md](NOTES.md)).

**Patch 1.3.1 (2026-12-12), through the gate:** `npm run release:gate -- --runner=claude-code`
passed 33 of 33 on this step's staging
([result](evals/results/automated-2026-12-12-claude-code-staging.md)), then production was
deployed (version `861cd84a`; the version to roll back to is `24e6b3fd`). The run covers Claude
only. A report spends plan units in this step, so the
runner answers the server's cost confirmation when it prepares M12. The manual record in `evals/staging-pass.json` is still step 18's, so the gate in CI
still blocks until a manual pass is recorded.
