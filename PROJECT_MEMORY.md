# learn-mcp (my fork of the CCDV-F Bootcamp Part I)

Last updated: 2026-12-09, handoff after steps 1 to 16 (the user is switching Claude accounts; next session continues at step 17)

**Start here in a new account:** `HANDOFF.md` (what the user does), then this file, then `journal/2026-12-09-handoff-steps-01-to-16.md`.

## What this project is

My fork of `panaversity/learn-mcp`: 21 build steps of one remote MCP server for the fictional client Stockroom, on Cloudflare Workers, Neon, Better Auth and D1. Each step is a copy of the previous one in its own folder, deployed as its own Worker `learn-mcp-step-NN` with its own resources. The rules live in `AGENTS.md`, and every step's `README.md` is the spec.

## Standing rules

- **Goal:** finish steps 7 to 20 fast, at maximum-marks quality.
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

## Current state

- **Live Workers:**
  - Steps 1 to 13 (account 1): `https://learn-mcp-step-NN.osama-minhas333.workers.dev/mcp`
  - Steps 14 to 16 (account 2): `https://learn-mcp-step-NN.osama-minhas-2.workers.dev/mcp`
  - All answer 401 without a token.
- **Steps 1 to 16 are complete:** code, deploy, both users seeded, screenshots, NOTES Results, Practice and Reflection. Tags `step-01-done` to `step-16-done` exist and are pushed. Tag commits and test counts:
  - Steps 1 to 5: `8651958` (3: 10, 4: 32, 5: 35 tests); step 6: `deef0c2`, 77
  - Step 7: `864745b`, 116; step 8: `a73e34d`, 132; step 9: `0eb9cbe`, 141
  - Step 10: `a987c9a`, 151; step 11: `ec92e36`, 166; step 12: `6ebeccb`, 179
  - Step 13: `136365a`, 194; step 14: `9559b27`, 210; step 15: `20e1ff6`, 236; step 16: `6ccf29a`, 283, plus SECURITY.md
- **Stray tags:** `step-08-donee` (also on origin) and `step-11-done,` (local only).
- **Git:** origin has everything up to `66e5c0b`. The handoff commits (2026-12-09) stay **local only**: the user said not to push them. Don't push them unless the user asks.
- **Secrets on this computer (git-ignored, not on GitHub):** `.env.account2` at the root; `.dev.vars` in steps 4 to 16; `.env` in steps 6 to 16. A new computer needs them copied by the user.
- **Local test database:** Docker container `learn-mcp-test-pg` (`npm run test:db`, port 54329).
- **Seeded data, steps 13 to 16 (both companies):** 141 orders and the policies.
  - Step 15: target 330,000 PKR, already crossed. Each company placed one 28,700 PKR order and received `order.created` and `sales.threshold_reached`.
  - Step 16: injection order `SO-20261209-INJECT` in each company.
- **Cloud usage, free plans:**
  - Account 1: Hyperdrive 10 of 10, D1 10 of 10.
  - Account 2: D1 `learn-mcp-step-14/15/16-auth`, Hyperdrive `learn-mcp-step-14` and `-14-enterprise` (shared by 14 to 16), queues and Workflows per step.
  - Neon `learn-mcp`: branches up to `step-14` (15 and 16 use `step-14`). Neon `stockroom-enterprise`: 10 of 10 branches, `step-14` used by 14 to 16. Migrations up to 0014 are applied to both `step-14` branches.

## Live / urgent items

- **Roll the account 2 Cloudflare API token** (it was shared in chat with consent) once steps 14 to 16 are graded.
- **Update the submission form:** last step 16, `https://learn-mcp-step-16.osama-minhas-2.workers.dev/mcp`.
- **Step 17 needs a resource plan:** account 2 still has free D1 and Hyperdrive, but the Neon enterprise project is full. Share `step-14` again, or delete an old graded branch only with the user's OK.

## Waiting on (the user)

- Defence videos for steps 4, 8, 10 and 15, at the end.
- The submission form update (above).
- Later:
  - `ANTHROPIC_API_KEY` in `.env` (steps 17 and 18)
  - a custom domain decision (step 18)
  - GitHub Actions secrets (step 18)
  - Stripe test keys (step 20)

## Next session starts at

1. Read `HANDOFF.md`, `journal/2026-12-09-handoff-steps-01-to-16.md` and `MY-TODO.md`. Check `git status` (main is ahead of origin by the local-only handoff commits; that is expected).
2. Step 17 (testing and observability), on Cloudflare account 2: settle the resource plan (Neon enterprise is full: share `step-14` or delete a graded branch with the user's OK) and have the user put `ANTHROPIC_API_KEY` into `step-17-testing-and-observability/.env` themselves.
3. Copy step 16 by "Copying a step" in `AGENTS.md` (load `.env.account2` first). Step 17 also needs `ARCHITECTURE.md`, `scripts/check-architecture.sh` in CI, the eval script and OpenTelemetry logs.
4. After building: give the screenshot prompts, and remind the user to sign up as both users and to switch on only that step's connector. Check D1 for both users before seeding.

## Where to look

- `HANDOFF.md`: what the user does to resume in a new Claude account or on a new computer.
- `journal/`: session journals. Latest: `2026-12-09-handoff-steps-01-to-16.md` (all 16 steps in one table). Before that: `2026-12-09-steps-13-to-16-seeding-and-screenshots.md`, `2026-12-09-steps-13-to-16.md`, `2026-12-09-steps-10-to-12.md`, `2026-12-08-steps-07-to-09.md`, `2026-12-08-chatgpt-steps-01-03-and-step-07-users.md`. Steps 1 to 6 predate the journals: see git history and their NOTES.
- `GUIDE-steps-01-09-remaining.md`: Roman Urdu how-to for connecting and screenshots (its status table is a stale 2026-12-08 snapshot).
- `MY-TODO.md`: the user's live checklist (what is left only for the user) and how to connect ChatGPT.
- `step-NN-*/NOTES.md`: per-step results, resources, the seeding block and the prompts to try.
- `step-16-security-hardening/SECURITY.md`: threat model, risks R1 to R8 and their tests.
- `step-NN-*/TENANCY.md`: the tenancy design, accumulated per step.
- `AGENTS.md`: the bootcamp rules, step list and "Copying a step".
