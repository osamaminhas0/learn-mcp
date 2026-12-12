# learn-mcp (my fork of the CCDV-F Bootcamp Part I)

Last updated: 2026-12-13, screenshots folders, v7 tags

**Start here in a new account:** `MY-TODO.md` (what the user does), then this file, then `journal/2026-12-13-screenshots-folders-v7-tags.md`. The grader's page is `GRADING-INDEX.md`.

## What this project is

My fork of `panaversity/learn-mcp`: 21 build steps of one remote MCP server for the fictional client Stockroom, on Cloudflare Workers, Neon, Better Auth and D1. Each step is a copy of the previous one in its own folder, deployed as its own Worker `learn-mcp-step-NN` with its own resources. The rules live in `AGENTS.md`, and every step's `README.md` is the spec.

## Standing rules

- **Goal:** the highest grade possible (top of the ranking is 955/1000; the user aims at 9.7/10 or better per step). All 21 steps are built and all seven videos are recorded; only the form is left (the user's).
- **Claude's part:** build, test, deploy after the tests pass, and commit each step (`step-NN: ...`, with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`). Push and tag only when the user asks in words, and push only to the fork's origin. **Never move a pushed tag:** add the next version (`-v4`, ...); the grader reads the highest version of each step's tag.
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
- **No personal emails in tracked files:** use `<claude-user-email>` and `<chatgpt-user-email>`; the real values are in Claude's private memory (`reference-test-user-emails`).
- **Pushing (CI has deploy-on-push jobs for steps 18 to 21, on other accounts' secrets):** a push to `main` whose head commit lacks `[skip ci]` and touches a step folder starts that step's deploy path. For doc or link changes: push one tag alone first (runs only the test jobs on that commit), then the other tags in one batch (more than three tags at once create no CI events), then `main` with `[skip ci]` in the head commit.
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
| 2026-12-08 | Emails: Claude = `<claude-user-email>` (user 1, shared tier); ChatGPT = `<chatgpt-user-email>` (user 2, "Arman Businesses's company", dedicated tier) on every sign-in step | User |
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
| 2026-12-10 | Step 17 evals: a full manual pass in both clients replaces the automated run (no Claude API credits); `npm run evals` kept, contract test in CI | User has no API key; checklist allows it |
| 2026-12-10 | Audit fixes (ChatGPT's independent review): scopes on Tasks/skills, import limits + per-row membership, durable `submit_draft` (order ref fixed before commit), cancel decided in Neon under an advisory lock, customers grouped by ID; steps 5 to 20; no migrations | User asked; report in `AUDIT-REMEDIATION-2026-12-10.md` |
| 2026-12-10 | NOTES keep their Results as dated evidence; fixes go in an "Audit remediation" section | Rewriting Results would claim things the screenshots don't show (Claude, user agreed) |
| 2026-12-10 | Step 20 on a third free Cloudflare account (subdomain `osama-minhas-3`, `.env.account3`), production plus staging Workers | Account 2 at its free limits |
| 2026-12-10 | Step 20 screenshots: reach the Free limit (150 units) with 36-month reports (36 units each, confirmed), then upgrade with Stripe test card in Checkout; the user types the card | Fastest honest path to "limit reached"; Claude never enters card data |
| 2026-12-11 | Step 21 1.3.1 (three review fixes, tool shapes unchanged) released 2026-12-10 21:30 UTC: staging check 16/16, eval gate passed (same fingerprint, so the 21/25 and 20/25 pass still applies), production | User asked for 1.3.1 live; recorded in CHANGELOG, RELEASE, NOTES |
| 2026-12-11 | `step-01-done` to `step-20-done` moved (tags-only force-push) to `7c5d5b7`; old targets are in each tag's message and in main's history | User asked in words (superseded the same day by the v3 tags below) |
| 2026-12-11 | New tags `step-01-done-v3` to `step-20-done-v3` and `step-21-done-v2` on `c3b5235`, the audited commit; nothing moved | The `-v2` tags on `ecd0c1e` outranked the moved base tags, so the grader would have read code whose typecheck failed (15 to 19) and NOTES without "How to run it" (Claude, in the user's "final kr k push") |
| 2026-12-11 | Typo tags `step-08-donee` (was `eb4ecfe`, origin) and `step-11-done,` (was `055a5aa`, local) deleted | User asked to remove anything that could confuse the grader |
| 2026-12-11 | `GUIDE-steps-01-09-remaining.md` and `HANDOFF.md` removed; `MY-TODO.md` is the user's page, `GRADING-INDEX.md` the grader's | Both were stale and contradicted the state (Claude, within the user's request) |
| 2026-12-11 | Steps 6 to 21 allow 30 s per test (`testTimeout`) | The data-matrix test took 5.01 s on this laptop in steps 17 and 18 (Claude) |
| 2026-12-11 | Steps 19 and 20: the copied step 18 release history points to step 18; a note says they were deployed by hand and the eval gate (record still step 18's) would block them | Honesty over re-running a 60-prompt manual pass (Claude) |
| 2026-12-11 | Regenerated `worker-configuration.d.ts` files are reverted, never committed | They are generated again by every typecheck, so the diff is only noise |
| 2026-12-11 | Steps stay on Wrangler, not converted to the `cf` CLI | Converting 21 graded steps before submission is riskier than the mark (Claude) |
| 2026-12-12 | Only the "safe set" before grading: no `server.ts` split, no schema changes | User chose it |
| 2026-12-12 | Row 6 fixed by descriptions only (steps 18/19/20 releases 1.1.2/1.2.1/1.3.1), plus eval case M21 (M22 in step 20) | Patch keeps every tool shape; the gate's fingerprint forces a new eval (Claude) |
| 2026-12-12 | Evals without an API key: `--runner=claude-code` (`scripts/claude-code.ts`): only this server, Claude Code's tools off, settings and skills off, no tool approved in choice runs, token in a temp file | Measures the server's tools, runs nothing, keeps the token off the command line (Claude) |
| 2026-12-12 | `npm run check:faults` in steps 18 and 21 (one rule broken at a time; the guarding test file must fail) | Proves the tests guard what they claim (Claude) |
| 2026-12-12 | Steps 18 to 20 released to production only after the Claude Code eval passed the gate (31/31, 31/31, 33/33) | Never deploy past a BLOCKED gate (Claude) |
| 2026-12-12 | Cases M12 and S08 are `looks_first`: real data on staging, one read-only look allowed, the next call graded; the blocked first run (29/31) is kept and explained in step 18's NOTES | Their descriptions ask for the look; baseline and descriptions untouched (Claude) |
| 2026-12-12 | `check:live-rls` run on step 21's production (user approved): passed, 15 of 15 tables; it now requires every policy, not just one, to name the tenant | Postgres ORs permissive policies; a planted `USING (true)` passed the first version (Claude) |
| 2026-12-12 | Event relay cron of steps 15 to 20: every six hours instead of every minute (off on step 20 staging), applied with `wrangler triggers deploy` | Each run woke Neon, so its databases never slept and the free compute hours were running out before grading; the queue already sends events at once (Claude, in the user's last check) |
| 2026-12-13 | Typecheck reads the secrets' names from `.dev.vars.example` (`wrangler types --env-file`), CI no longer copies the example to `.dev.vars`, and every step's `test:db` uses the pgvector image | In a fresh clone the typecheck of steps 4 to 21 failed: `.dev.vars` is git-ignored, and both this computer and CI hid it. Found by cloning the tag like a grader; a Windows clone also has CRLF files, which broke one step 21 test (Claude) |
| 2026-12-12 | Step 21's automated eval stays recorded as 19/25 (below 80%); the manual pass is the release record | Never tune the test after seeing the number (Claude) |
| 2026-12-12 | Step 18's `src/cache.ts` (a failed KV write is logged, not thrown; placement cached 5 minutes) brought into steps 14 to 17, tested and deployed | With account 2's 1,000 KV writes a day used up, their signed-in `/mcp` calls answered 500 after about 04:00 UTC, so Claude could not connect to step 15; a check without a token (401) never showed it. The limit can still run out; the servers now survive it. User asked |
| 2026-12-13 | Next tags on all 21 steps, not only the six milestones: `step-01-done-v6` to `step-20-done-v6`, `step-21-done-v5` | The user's new reflections (steps 2 to 21) and `CLIENT.md` are later than the v5 tags, so a grader reading v5 would miss them (Claude) |
| 2026-12-13 | Every screenshot is in its step's `screenshots/` folder; `claude.png` and `chatgpt.png` are also kept in the step folder | User asked for the folders; `SUBMITTING.md` and the checklists look for those two in the step folder. The v6 tags (step 21: v5) are older than this and have the images loose, so the user asked for the next tags |

## Current state

- **Live Workers** (all checked 2026-12-11: steps 1 to 3 answer `tools/list`, steps 4 to 21 answer 401 without a token):
  - Steps 1 to 13 (account 1): `https://learn-mcp-step-NN.osama-minhas333.workers.dev/mcp`
  - Steps 14 to 19 (account 2): `https://learn-mcp-step-NN.osama-minhas-2.workers.dev/mcp`
  - Steps 20 and 21 (account 3): `https://learn-mcp-step-NN.osama-minhas-3.workers.dev/mcp`, staging `learn-mcp-step-NN-staging`
- **Tags to grade:** `step-01-done-v7` to `step-20-done-v7` and `step-21-done-v6`, all on `d951305` (pushed 2026-12-13; 14 of 14 CI runs passed). The `-v6` tags and `step-21-done-v5` are on `fed344b` (same code, screenshots still loose in the step folders). The `-v5` tags and `step-21-done-v4` are on `3fb4d1a` (same code, before the new reflections and the video links). The `-v4` tags and `step-21-done-v3` are on `48ffade` (typecheck failed there in a fresh clone), the `-v3` tags and `step-21-done-v2` on `c3b5235`. Older `step-NN-done` (on `7c5d5b7`, `step-21-done` on `2d75eda`) and `step-NN-done-v2` (on `ecd0c1e`) stay as history.
- **Tests (typecheck and `npm test` all passing; steps 17 to 21 run again 2026-12-12):** 3, 6, 10, 32, 38, 81, 120, 136, 145, 155, 174, 193, 210, 231, 258, 310, 360, 363, 396, 418, 203. (Steps 14 to 17 gained `cache.test.ts` on 2026-12-12; at the v3 tags they have 230, 257, 309 and 359.)
- **Releases 1.1.2 / 1.2.1 / 1.3.1 (steps 18 / 19 / 20):** live in production (versions `b64e6ee1`, `5e56f18d`, `861cd84a`; roll back to `38ff5328`, `44ce6ba2`, `24e6b3fd`). Each staging has a seeded eval user, `eval-bot@stockroom-evals.example` (password in the step's git-ignored `.env`).
- **Neon compute hours:** free plan, 100 a month per project; used up means the project's databases stop. The relay cron of steps 15 to 20 is `0 */6 * * *` (none on staging) so they can sleep. Check with `pg_postmaster_start_time()`, or the Neon console.
- **Step 21 (capstone, Stockroom Inventory):** 22 tools, 1.3.1 live. The CI run for `208a1b7` was approved by the user at 08:01 UTC on 2026-12-11 and redeployed the same code: production Worker version `88672d5e`, staging `dfc5fd63` (CHANGELOG has it). NOTES has the core-row map, evals (Claude 21/25, ChatGPT 20/25), demo script, price, required reading, reflection; CLIENT.md (the user's) has all 5 acceptance tests passed.
- **Step 20:** Claude's company on Free (148/150 used), ChatGPT's company on Pro (Stripe test subscription).
- **NOTES (steps 1 to 21):** one header format (`**Live MCP URL:**`), "How to run it" everywhere, and the video links on the milestone steps (also in `GRADING-INDEX.md`). All are unlisted YouTube videos that open without signing in. Checked 2026-12-13; all are within the length limit except the step 8 defence (5:21, the limit is five minutes).
- **CI:** Actions enabled. Pushing the first tag alone runs all 14 workflows' test jobs on that commit (results in the journal). Main's later commits carry `[skip ci]`.
- **Secrets on this computer (git-ignored):** `.env.account2`, `.env.account3` at the root; `.dev.vars` and `.env` in the step folders.
- **Local test database:** Docker container `learn-mcp-test-pg` (`npm run test:db`, port 54329).
- `tmp/` and `explainer/` at the root are untracked and not from these sessions; don't commit them unasked. `RANKING.md` is bootcamp-owned: never commit a change to it.
- **`claude` CLI** (`C:/Users/Osama Minhas/.local/bin/claude`): signed in on 2026-12-12 (Pro plan).

## Live / urgent items

- **Update the submission form** before Sunday 2026-12-13, 11:59 PM PKT: last step 21, `https://learn-mcp-step-21.osama-minhas-3.workers.dev/mcp`, the step 21 defence link.
- **Roll the Cloudflare API tokens** of accounts 2 and 3 (shared with Claude) once graded.

## Waiting on (the user)

- A look at each Neon project's compute hours this month (console.neon.tech); steps 17 to 20 share the project that was running out.
- Optional: trim the step 8 defence by about 25 seconds in YouTube Studio (the link stays the same).
- Optional, own words only: step 1's reflection still says nothing was tough. Claude points it out, never writes it.

## Next session starts at

1. Check `git status` and `git log origin/main..HEAD`.
2. Row 6 is closed (retaken 2026-12-12, audit entry 147, in step 18's NOTES).
3. Any later change to a step folder the grader should see needs the next tags (`-v8`, `step-21-done-v7`) and the new names in `GRADING-INDEX.md`, when the user asks: push one tag alone (runs the CI test jobs), then the rest in one batch, then `main` with `[skip ci]` in its head commit.
4. Remind the user about the submission form.

## Where to look

- `GRADING-INDEX.md`: the grader's one page (tags, URLs, tests, evidence per step).
- `journal/`: session journals. Latest: `2026-12-13-screenshots-folders-v7-tags.md`. Before that: `2026-12-13-video-links-v6-tags.md`, `2026-12-12-row6-fix-evals-fault-checks.md`, `2026-12-11-grading-audit-v3-tags.md`, `2026-12-11-final-review-steps-01-to-21.md`, `2026-12-09-handoff-steps-01-to-16.md` (all 16 steps in one table), `2026-12-09-steps-13-to-16-seeding-and-screenshots.md`, `2026-12-09-steps-13-to-16.md`, `2026-12-09-steps-10-to-12.md`, `2026-12-08-steps-07-to-09.md`, `2026-12-08-chatgpt-steps-01-03-and-step-07-users.md`. Steps 1 to 6 predate the journals: see git history and their NOTES.
- `MY-TODO.md`: the user's live checklist (videos, form, clean-up) and what to do on a new account or computer.
- `step-NN-*/NOTES.md`: per-step results, resources, the seeding block and the prompts to try.
- `step-16-security-hardening/SECURITY.md`: threat model, risks R1 to R8 and their tests.
- `step-NN-*/TENANCY.md`: the tenancy design, accumulated per step.
- `AGENTS.md`: the bootcamp rules, step list and "Copying a step".
