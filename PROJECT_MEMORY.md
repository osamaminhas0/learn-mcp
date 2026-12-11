# learn-mcp (my fork of the CCDV-F Bootcamp Part I)

Last updated: 2026-12-11, step 21 1.3.1 released to staging and production

**Start here in a new account:** `HANDOFF.md` (what the user does), then this file, then `journal/2026-12-11-final-review-steps-01-to-21.md`.

## What this project is

My fork of `panaversity/learn-mcp`: 21 build steps of one remote MCP server for the fictional client Stockroom, on Cloudflare Workers, Neon, Better Auth and D1. Each step is a copy of the previous one in its own folder, deployed as its own Worker `learn-mcp-step-NN` with its own resources. The rules live in `AGENTS.md`, and every step's `README.md` is the spec.

## Standing rules

- **Goal:** 900+ of 1000 at grading. All 21 steps are built; only the defence and demo videos are left (the user's).
- **Claude's part:** build, test, deploy after the tests pass, and commit each step (`step-NN: ...`, with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`). Push and tag (`step-NN-done`) only when the user asks in words, and push only to the fork's origin.
- **The user's part (2026-12-09):** only the screenshots, Practice and Reflection. Claude does everything else in a step. After building, Claude gives the user the Claude and ChatGPT screenshot prompts. Defence videos are recorded at the end, so leave them marked pending.
- **Never** open PRs to `panaversity/learn-mcp`. Never edit any bootcamp `README.md` (exclude it from bulk sed or copies).
- **Secrets never go in chat.**
  - Tokens go only in the git-ignored `.env`, `.dev.vars` or `.env.account2`.
  - For steps 14 and later, load account 2 with `set -a; . ../.env.account2; set +a` before wrangler or the scripts.
  - Mask connection strings and never print them (pipe script output through `grep -viE "postgres(ql)?://"`).
  - Never commit `.env`, `.dev.vars` or `dist/`.
- **The practice answers, reflections and defence videos are the user's own work.** Claude never writes them, never supplies answers to copy, and never writes a defence script. If the user has already written them, commit them unchanged and say so in the commit message.
- Don't type passwords or create accounts for the user. Ask before deleting cloud resources.
- Reply in short Roman Urdu or simple English when the user writes in Roman Urdu.
- **Before seeding:** check D1 (`SELECT email FROM user`) that both users really signed up. On 2026-12-09 ChatGPT's sign-up had silently not happened.
- **When screenshots arrive:**
  - Check each one: the right step's tool was called (not an answer from chat history), and the right user.
  - Then confirm the claim in the database (report decisions, cancellations, the event outbox, the audit log) before writing Results.
  - Ask for a retake only when the evidence is not on screen.
  - Remind the user to switch on only that step's connector.

## Key decisions

| Date | Decision | Why / who |
| --- | --- | --- |
| 2026-12-08 | Workers AI scripts via `getPlatformProxy` + `scripts/wrangler.ai.jsonc` (uses `wrangler login`) | No API token needed (Claude) |
| 2026-12-08 | Policy threshold 0.57, product threshold 0.5 (bge-m3); test embedder 0.2 with its own baseline | Sweep: answerable ≥0.60, off-topic ≤0.52; CI runs offline |
| 2026-12-08 | Widgets: Vite singlefile → `dist/widgets.generated.ts`; skills → `dist/skills.generated.ts`; `pre*` npm scripts rebuild both | Worker and Vitest both import the generated strings |
| 2026-12-08 | Widget pages hold no data; versioned `ui://stockroom/v1/...` URIs | Same bytes for every company; hosts cache pages |
| 2026-12-08 | Widget size of about 460 KB accepted, with a 600 KB test cap | Production mode doesn't shrink it; documented |
| 2026-12-08 | Emails: Claude = `osama.minhas333@gmail.com` (user 1, shared tier); ChatGPT = `armanbusinesses9@gmail.com` (user 2, "Arman Businesses's company", dedicated tier) on every sign-in step | User |
| 2026-12-08 | The currency setting is a preference only; prices stay in PKR | Documented limitation (Claude) |
| 2026-12-08 | Deleted Neon `step-05/06/07/08/09-dev`; no dev branches from step 10 (local tests use Docker `learn-mcp-test-pg`) | Neon's 10-branch limit; user approved |
| 2026-12-08 | Hyperdrive sharing: step 11's dedicated tier uses step 10's enterprise config and branch; step 12 uses step 11's shared and step 10's enterprise configs and branches | Cloudflare's 10-config limit; user chose "share" |
| 2026-12-08 | Skills answers use `cacheScope: "private"`, `ttlMs: 0`; admin playbook text is fenced as data | Per-company content; prompt injection |
| 2026-12-08 | Rate limit of 20 write calls per user per minute in the single tool wrapper (`readOnlyHint !== true`) | New write tools can't skip it |
| 2026-12-08 | Queue retries only unexpected errors; bad rows are `failed`, a removed user's rows `refused`; DLQ marks rows failed | A retry can't fix data |
| 2026-12-08 | `compatibility_date` = today in UTC (2026-12-08 for steps 10 to 16) | workerd rejects a local date ahead of UTC |
| 2026-12-09 | Step 13 reuses step 11's shared and step 10's enterprise Hyperdrive and branches; it took account 1's last free D1 | Free-plan limits; user chose "share" |
| 2026-12-09 | Steps 14 to 16 on a second free Cloudflare account (subdomain `osama-minhas-2`) | Keeps steps 1 to 13 live until graded; user chose it and gave an API token |
| 2026-12-09 | Steps 15 and 16 share step 14's Neon branches and Hyperdrive configs; migrations only add tables | Neon enterprise project at 10 of 10 branches (Claude, within "share") |
| 2026-12-09 | Step 16: scopes `stockroom:read`/`stockroom:write` per tool via `requireScopes`; role stays in the DB | Least privilege; advertised in 401, PRM and registration defaults |
| 2026-12-09 | Step 16: confirmations with the SDK's `createRequestStateCodec` (bind org+user, tool + args hash, 5 min), one sealed value for elicitation and the two-call fallback | One verifier, no data in the token |
| 2026-12-09 | Step 16: outsider text in ⟦ ⟧ + note; append-only `audit_log` (no arguments); 120 reads/min separate from 20 writes | Injection, audit, confirmations double writes |
| 2026-12-09 | Write code with backslashes via the Write/Edit tools, never bash heredoc or sed | The shell mangled double backslashes and backslash-b in regexes |
| 2026-12-09 | Temporary DB check scripts go in the step's `scripts/_tmp-*.ts` (to import `pg`) and are deleted right after | The scratchpad has no `node_modules` (Claude) |
| 2026-12-09 | Step 16's wrong-token proof is a `curl.exe` 401 recorded in NOTES, not a screenshot | The checklist needs wrong token **or** another user's data; ChatGPT's screenshot covers the latter (Claude) |
| 2026-12-09 | `HANDOFF.md` is the human entry point; it points here for state rather than repeating it | The user switched Claude accounts; one source of state can't drift (Claude) |
| 2026-12-09 | `GUIDE-steps-01-09-remaining.md` is a historical snapshot; `MY-TODO.md` is the live list | Its status table is from 2026-12-08 and is stale (Claude) |
| 2026-12-10 | Step 17 evals: a full manual pass in both clients replaces the automated run (no Claude API credits); `npm run evals` kept, contract test in CI | User has no API key; checklist allows it |
| 2026-12-10 | Audit fixes (ChatGPT's independent review): scopes on Tasks/skills, import limits + per-row membership, durable `submit_draft` (order ref fixed before commit), cancel decided in Neon under an advisory lock, customers grouped by ID; steps 5 to 20; no migrations | User asked; report in `AUDIT-REMEDIATION-2026-12-10.md` |
| 2026-12-10 | NOTES keep their Results as dated evidence; fixes go in an "Audit remediation" section | Rewriting Results would claim things the screenshots don't show (Claude, user agreed) |
| 2026-12-10 | Step 20 on a third free Cloudflare account (subdomain `osama-minhas-3`, `.env.account3`), production plus staging Workers | Account 2 at its free limits |
| 2026-12-10 | Step 20 screenshots: reach the Free limit (150 units) with 36-month reports (36 units each, confirmed), then upgrade with Stripe test card in Checkout; the user types the card | Fastest honest path to "limit reached"; Claude never enters card data |
| 2026-12-11 | Step 21 1.3.1 (three review fixes, tool shapes unchanged) released 2026-12-10 21:30 UTC: staging check 16/16, eval gate passed (same fingerprint, so the 21/25 and 20/25 pass still applies), production | User asked for 1.3.1 live; recorded in CHANGELOG, RELEASE, NOTES |
| 2026-12-11 | `step-01-done` to `step-20-done` moved (tags-only force-push) to `7c5d5b7`, the reviewed code, same as `step-21-done`; old targets are in each tag's message and in main's history; stray tags left | The grader reads the code at `step-NN-done`; user asked in words |
| 2026-12-11 | Regenerated `worker-configuration.d.ts` files are reverted, never committed | Step 20's picks up real Stripe test IDs from the local env |
| 2026-12-11 | Steps stay on Wrangler, not converted to the `cf` CLI | Converting 21 graded steps before submission is riskier than the mark (Claude) |

## Current state

- **Live Workers:**
  - Steps 1 to 13 (account 1): `https://learn-mcp-step-NN.osama-minhas333.workers.dev/mcp`
  - Steps 14 to 19 (account 2): `https://learn-mcp-step-NN.osama-minhas-2.workers.dev/mcp`
  - Steps 20 and 21 (account 3): `https://learn-mcp-step-NN.osama-minhas-3.workers.dev/mcp`, staging `learn-mcp-step-NN-staging`
- **Steps 1 to 21 are complete and tagged** (`step-01-done` to `step-20-done` on `7c5d5b7`; `step-21-done` on `2d75eda`, the 1.3.1 release record, same code). All 21 pass typecheck and tests (re-run 2026-12-11): 3, 6, 10, 32, 38, 81, 120, 136, 145, 155, 174, 193, 210, 230, 257, 309, 359, 362, 395, 417, 203.
- **Step 21 (capstone, Stockroom Inventory):** 22 tools, live at 1.3.1 on staging and production (Worker versions `b9be7400`, `0d3e64f6`). `step-21-done` moved from `7c5d5b7` to `2d75eda` and force-pushed on 2026-12-11 at the user's request (old target in the tag message). CLIENT.md's results table (the user's) has all 5 acceptance tests, each Passed. NOTES has the core-row map, evals (Claude 21/25, ChatGPT 20/25), demo script, price, required reading, reflection; CLIENT.md is the user's; RELEASE.md, OBSERVABILITY.md, CHANGELOG.md added 2026-12-11.
- **Every NOTES from step 1 to 21** has a "How to run it" section; milestone steps have a "Defence video" section marked pending.
- **Step 20:** code, tests, deploy (staging and production), Stripe test mode set up (commit `b396753`). Both users signed up (checked D1 2026-12-10) and seeded: Claude user shared tier, ChatGPT user dedicated tier, 141 orders, 3 policies, 12 products each, both on Free (150 units). Screenshots, Results (checked in DB), Practice and Reflection committed and pushed (`99b8b68`). Claude's limit retaken after cancelling Pro (DB: subscription.deleted 07:31 UTC, three over_limit rows). Tagged `step-20-done`. Now: Claude's company on Free (148/150 used), ChatGPT's company on Pro (test subscription).
- **Stray tags:** `step-08-donee` (also on origin) and `step-11-done,` (local only).
- **Audit fixes:** committed `eabb4a9` (steps 5 to 19) and `016573d` (step 20), pushed. Redeployed 2026-12-10 (5 to 20, plus staging for 18 to 20); every /mcp checked (401 without token, PRM 200). Tags `step-01-done-v2` to `step-20-done-v2` created on `ecd0c1e` and pushed 2026-12-10; the old `step-NN-done` tags were not moved.
- **Git:** origin has main and `step-21-done` as of 2026-12-11. `tmp/` at the root is untracked and not from these sessions; don't commit it unasked.
- **CI:** Actions enabled on the fork (user, 2026-12-11). On commit `2d75eda` every workflow (steps 8 to 21) is green; step-21's main run (48652830326) passed test, deploy-staging (staging now Worker `ba87d5ca`, 1.3.1), check-staging and release-gate, and its `deploy-production` job waits for the manual approval (production already runs 1.3.1). Older red runs (step-16, step-19 failed and step-18 cancelled on 2026-12-09) are superseded by green ones.
- **Secrets on this computer (git-ignored):** `.env.account2`, `.env.account3` at the root; `.dev.vars` and `.env` in the step folders.
- **Local test database:** Docker container `learn-mcp-test-pg` (`npm run test:db`, port 54329).

## Live / urgent items

- **Roll the account 2 Cloudflare API token** (shared in chat with consent) once graded; same for any account 3 token.
- **Update the submission form:** last step 21, `https://learn-mcp-step-21.osama-minhas-3.workers.dev/mcp`.
- **step-21 `deploy-production` job is waiting** for approval on the GitHub `production` environment (user's decision: approve to redeploy the same 1.3.1 and smoke-test it, or reject).

## Waiting on (the user)

- Defence videos for steps 4, 8, 10, 15, 18 and 21, and the step 21 demo video (up to three minutes); links go in each step's NOTES "Defence video" section.
- Optional, the user's own words only: step 20's reflection is short. (Step 16's reflection was fixed by the user on 2026-12-11.)

## Next session starts at

1. Check `git status` and `git log origin/main..HEAD`.
2. When the user sends video links: add them to the NOTES "Defence video" sections (and the step 21 demo link), commit, push.
3. Remind the user: submission form (step 21 URL) before Sunday 2026-12-13, 11:59 PM PKT.

## Where to look

- `HANDOFF.md`: what the user does to resume in a new Claude account or on a new computer.
- `journal/`: session journals. Latest: `2026-12-11-final-review-steps-01-to-21.md`. Before that: `2026-12-09-handoff-steps-01-to-16.md` (all 16 steps in one table), `2026-12-09-steps-13-to-16-seeding-and-screenshots.md`, `2026-12-09-steps-13-to-16.md`, `2026-12-09-steps-10-to-12.md`, `2026-12-08-steps-07-to-09.md`, `2026-12-08-chatgpt-steps-01-03-and-step-07-users.md`. Steps 1 to 6 predate the journals: see git history and their NOTES.
- `GUIDE-steps-01-09-remaining.md`: Roman Urdu how-to for connecting and screenshots (its status table is a stale 2026-12-08 snapshot).
- `MY-TODO.md`: the user's live checklist (what is left only for the user) and how to connect ChatGPT.
- `step-NN-*/NOTES.md`: per-step results, resources, the seeding block and the prompts to try.
- `step-16-security-hardening/SECURITY.md`: threat model, risks R1 to R8 and their tests.
- `step-NN-*/TENANCY.md`: the tenancy design, accumulated per step.
- `AGENTS.md`: the bootcamp rules, step list and "Copying a step".
