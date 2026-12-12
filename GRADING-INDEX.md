# Grading index: steps 1 to 21

One page for the grader: which tag to read, where each step's server runs, and where its
evidence is. Everything here is also in each step's `NOTES.md`.

## Which tag to grade

| Steps | Tag to grade | Why |
| --- | --- | --- |
| 1 to 20 | `step-NN-done-v7` (for example `step-07-done-v7`) | the highest version of each step's tag ([SUBMITTING.md section 6](SUBMITTING.md#6-tag-each-finished-step)) |
| 21 | `step-21-done-v6` | the same |

All 21 of these tags point at **one commit**. Its code is the code of the last full check
(2026-12-13, from a fresh clone); only documents changed after it (the video links, the
reflections, `CLIENT.md`, the place of the screenshots and this page). The older tags are kept so history stays readable; they point at earlier
states of the same code.

- **Fork:** synced with `panaversity/learn-mcp` (0 commits behind on 2026-12-13; the last sync, after the tags, changed only bootcamp documents).
- **Screenshots:** all of a step's Claude and ChatGPT screenshots are in its `screenshots/` folder;
  `claude.png` and `chatgpt.png` are also in the step folder itself.
- **Not submitted:** the exam-preparation steps 22 to 24.
- **Defence and demo videos** (YouTube, unlisted, no sign-in; also in each step's `NOTES.md`):

| Step | Video |
| --- | --- |
| 4 | [Defence](https://youtu.be/BqVdUbmLCqQ) |
| 8 | [Defence](https://youtu.be/vm9cmXtWP2A) |
| 10 | [Defence](https://youtu.be/ed-ko-fYGUQ) |
| 15 | [Defence](https://youtu.be/fk1QVRLWlpo) |
| 18 | [Defence](https://youtu.be/Ir9ZQQoIHYc) |
| 21 | [Defence](https://youtu.be/Hkhj4cN2Wqg), [demo for a client](https://youtu.be/2tKV6nEWUpc) |

## Steps at a glance

Tests are `npm run typecheck` and `npm test` in each step folder, both passing for all 21
steps from a fresh clone on 2026-12-13. From step 4, every `/mcp` answers 401 without a token (OAuth through Better
Auth); steps 1 to 3 need no sign-in. Steps 7 to 21 keep a cross-tenant suite passing.

| Step | Live `/mcp` | Tests | Screenshots | Evidence beyond NOTES.md |
| --- | --- | ---: | ---: | --- |
| 01 Hello world | [step 01](https://learn-mcp-step-01.osama-minhas333.workers.dev/mcp) | 3 | 2 | |
| 02 Tool design | [step 02](https://learn-mcp-step-02.osama-minhas333.workers.dev/mcp) | 6 | 5 | `DESIGN.md` |
| 03 Resources and prompts | [step 03](https://learn-mcp-step-03.osama-minhas333.workers.dev/mcp) | 10 | 4 | |
| 04 Auth (milestone) | [step 04](https://learn-mcp-step-04.osama-minhas333.workers.dev/mcp) | 32 | 3 | NOTES: security review |
| 05 Relational databases | [step 05](https://learn-mcp-step-05.osama-minhas333.workers.dev/mcp) | 38 | 7 | NOTES: 1NF to 3NF walkthrough, ER diagram; `db/migrations/` |
| 06 Neon in production | [step 06](https://learn-mcp-step-06.osama-minhas333.workers.dev/mcp) | 81 | 6 | NOTES: data matrix, query check and the bugs each caught |
| 07 Multi-tenancy | [step 07](https://learn-mcp-step-07.osama-minhas333.workers.dev/mcp) | 120 | 7 | `TENANCY.md` |
| 08 Search by meaning (milestone) | [step 08](https://learn-mcp-step-08.osama-minhas333.workers.dev/mcp) | 136 | 2 | `evals/retrieval.json` (in CI), `TENANCY.md` |
| 09 MCP Apps widgets | [step 09](https://learn-mcp-step-09.osama-minhas333.workers.dev/mcp) | 145 | 7 | `widgets/`, `TENANCY.md` |
| 10 Skills over MCP (milestone) | [step 10](https://learn-mcp-step-10.osama-minhas333.workers.dev/mcp) | 155 | 7 | `skills/`, NOTES: client support |
| 11 Durable Objects | [step 11](https://learn-mcp-step-11.osama-minhas333.workers.dev/mcp) | 174 | 10 | `src/user-state.ts` |
| 12 Queues | [step 12](https://learn-mcp-step-12.osama-minhas333.workers.dev/mcp) | 193 | 7 | NOTES: idempotency, authority at run time |
| 13 Workflows | [step 13](https://learn-mcp-step-13.osama-minhas333.workers.dev/mcp) | 210 | 15 | NOTES: durable execution, authority at run time |
| 14 Tasks | [step 14](https://learn-mcp-step-14.osama-minhas-2.workers.dev/mcp) | 231 | 17 | NOTES: client support, task lifecycle |
| 15 Events (milestone) | [step 15](https://learn-mcp-step-15.osama-minhas-2.workers.dev/mcp) | 258 | 12 | NOTES: delivery modes, duplicates |
| 16 Security hardening | [step 16](https://learn-mcp-step-16.osama-minhas-2.workers.dev/mcp) | 310 | 8 | `SECURITY.md` |
| 17 Testing and observability | [step 17](https://learn-mcp-step-17.osama-minhas-2.workers.dev/mcp) | 360 | 7 | `ARCHITECTURE.md`, `scripts/check-architecture.sh`, `evals/RESULTS.md`, `OBSERVABILITY.md` |
| 18 Deploy and test (milestone) | [step 18](https://learn-mcp-step-18.osama-minhas-2.workers.dev/mcp) | 363 | 18 | `RELEASE.md`, `DEPLOYMENT.md`, `TEST-PLAN.md`, `CHANGELOG.md` |
| 19 Generative UI dashboard | [step 19](https://learn-mcp-step-19.osama-minhas-2.workers.dev/mcp) | 396 | 9 | `DASHBOARD.md`, `evals/dashboard-cases.json` |
| 20 Billing and distribution | [step 20](https://learn-mcp-step-20.osama-minhas-3.workers.dev/mcp) | 418 | 6 | `BILLING.md`, `DISTRIBUTION.md` |
| 21 Capstone (milestone) | [step 21](https://learn-mcp-step-21.osama-minhas-3.workers.dev/mcp) | 203 | 16 | `CLIENT.md`, `RELEASE.md`, `OBSERVABILITY.md`, `CHANGELOG.md`, `SECURITY.md`, `ARCHITECTURE.md` |

Step 21 is a new product (Stockroom Inventory), so its test count starts again.

## Signing in and running it yourself

- **Connect:** add a step's `/mcp` URL as a custom connector in Claude or ChatGPT. From
  step 4, fill in a name, any email and a password of at least 10 characters on the page
  that opens, and choose **Create account** (there is no email check; step 4's
  `NOTES.md` lists that as a known gap).
- **A new account starts in its own empty company.** That is tenant isolation working, not
  missing data: lists, searches and dashboards come back empty until that company has
  records. The seeded companies are the ones in each step's screenshots.
- **The first call after a quiet spell can take a few seconds,** because a sleeping Neon
  database has to wake up.
- **From a fresh clone:** Node 24 and Docker, then in a step folder `npm ci`,
  `npm run typecheck`, `npm run test:db` (from step 5; start it once, the same database on
  port 54329 serves every step) and `npm test`. No secrets or cloud accounts are needed.

## Where the servers run

The free plans' limits (10 D1 databases and 10 Hyperdrive configs per Cloudflare account,
10 branches per Neon project) are why the steps span three Cloudflare accounts, and why a
few steps share Neon branches or Hyperdrive configs. Each step's `NOTES.md` (Resources)
and `TENANCY.md` say exactly what it uses and what it shares.

| Steps | Cloudflare account (workers.dev subdomain) |
| --- | --- |
| 1 to 13 | `osama-minhas333` |
| 14 to 19 | `osama-minhas-2` |
| 20 and 21 | `osama-minhas-3` (production and staging Workers) |

## Reviews and CI

- **Independent review:** an outside review of steps 1 to 19 on 2026-12-10 found seven
  issues; each fix and its regression test is in
  [AUDIT-REMEDIATION-2026-12-10.md](AUDIT-REMEDIATION-2026-12-10.md), and each affected
  step's `NOTES.md` has an "Audit remediation" section.
- **CI:** `.github/workflows/step-08.yml` to `step-21.yml` run the architecture check,
  typecheck, the full suite (including the cross-tenant suite) and the retrieval question
  set on every push that touches the step ([Actions](https://github.com/osamaminhas0/learn-mcp/actions)).
- **Do the tests guard what they claim?** Steps 18 and 21 have `npm run check:faults`:
  it breaks one rule at a time (the tenant setting, a role check, authority at run time,
  the confirmation's user binding, the company prefix on keys) and expects the test file
  that guards it to fail. 5 of 5 and 6 of 6 caught on 2026-12-11; the tables are in each
  step's `evals/results/fault-checks-2026-12-11.md`.
- **Is the real database locked down, not only the test copy?** Step 21's
  `npm run check:live-rls -- --production` reads the Neon catalog: passed on 2026-12-12, the
  connector role can't skip row-level security and all 15 company tables force it.
- **Evals without an API key:** steps 17 to 21 run the tool-choice eval through Claude
  Code on a Claude plan (`npm run evals -- --runner=claude-code`; step 21: `npm run
  evals`). Step 18's test plan row 6 (`compare_designs`) is fixed in release 1.1.2,
  passed when retaken in Claude on 2026-12-12 (audit log checked), and is now an eval case
  (M21); see step 18's `NOTES.md`. The release gate passed on staging
  for steps 18 (31 of 31), 19 (31 of 31) and 20 (33 of 33), and all three patches are in
  production. Step 21's automated run scored 19 of 25, below its baseline; its `NOTES.md`
  says why, and the manual pass stays its release record.
- **Free-plan limits met in production (2026-12-12):** steps 14 to 17 now survive a used-up
  KV write limit, and the event relay of steps 15 to 20 runs every six hours, so it no
  longer keeps Neon awake; see "KV limit fix" and "Neon compute hours fix" in their `NOTES.md`.
- **Session journals:** `journal/` records what was built each day and why.
