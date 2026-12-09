# learn-mcp (my fork of the CCDV-F Bootcamp Part I)

Last updated: 2026-12-09, steps 13 to 16 built, tested, deployed and committed

## What this project is

My fork of `panaversity/learn-mcp`: 21 build steps of one remote MCP server for the fictional client Stockroom, on Cloudflare Workers, Neon, Better Auth and D1. Each step is a copy of the previous one in its own folder, deployed as its own Worker `learn-mcp-step-NN` with its own resources. The rules live in `AGENTS.md`, and every step's `README.md` is the spec.

## Standing rules

- Goal: finish steps 7 to 20 fast, at maximum-marks quality. Claude builds, tests, deploys after the tests pass, and commits each step itself (`step-NN: ...`, with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`). The user tags `step-NN-done` and pushes in GitHub Desktop. Claude pushes only when explicitly asked, and only to the fork's origin.
- **Division of work (user, 2026-12-09):** the user does only the screenshots, Practice and Reflection; Claude does everything else in a step. After building, Claude gives the user the Claude and ChatGPT screenshot prompts. Defence videos are recorded at the end, so leave them marked pending.
- Never open PRs to `panaversity/learn-mcp`. Never edit any bootcamp `README.md` (exclude it from bulk sed or copies).
- Secrets never go in chat. Tokens go only in the git-ignored `.env`, `.dev.vars` or `.env.account2` (load it with `set -a; . ../.env.account2; set +a` before wrangler for steps 14+). Mask connection strings and never print them. Never commit `.env`, `.dev.vars` or `dist/`.
- **The practice answers, reflections and defence videos are the user's own work.** Claude never writes them, never supplies answers to copy, never writes a defence script, and never commits edits that strip a disclosure so that its work looks like the user's. Leave Practice and Reflection as placeholders.
- Don't type passwords or create accounts for the user. Ask before deleting cloud resources.
- Reply in short Roman Urdu or simple English when the user writes in Roman Urdu.
- **When the user sends screenshots, check them before writing NOTES results:** the right step's tool must be called (not an answer from chat history), and the right user.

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

## Current state

- **Live Workers:** steps 1 to 13 at `https://learn-mcp-step-NN.osama-minhas333.workers.dev/mcp` (account 1); steps 14 to 16 at `https://learn-mcp-step-NN.osama-minhas-2.workers.dev/mcp` (account 2). All answer 401 without a token.
- **Steps 1 to 12:** complete (screenshots, NOTES, Practice and Reflection). Tags `step-01-done` to `step-12-done` exist and are pushed (checked 2026-12-09). Stray typo tags: `step-08-donee` (also on origin) and `step-11-done,` (local only).
- **Steps 13 to 16:** code, tests, deploy, NOTES, TENANCY and CI done and committed: 13 ebe1d76 (194 tests), 14 2b731d2 (210), 15 7d6793b (236), 16 3ce7be8 (283, plus SECURITY.md). **No users or seeding yet**; Results, Practice and Reflection are placeholders.
- **Git:** main is ahead of origin (steps 13 to 16, MY-TODO, session close). Not pushed.
- **Cloud usage, free plans:**
  - Account 1: Hyperdrive 10 of 10, D1 10 of 10.
  - Account 2: D1 `learn-mcp-step-14/15/16-auth`, Hyperdrive `learn-mcp-step-14` and `-14-enterprise` (shared by 14 to 16), queues and Workflows per step.
  - Neon `learn-mcp`: branches up to `step-14` (15 and 16 use `step-14`). Neon `stockroom-enterprise`: 10 of 10 branches, `step-14` used by 14 to 16.
  - Migrations up to 0014 are applied to both `step-14` branches.

## Live / urgent items

- **Roll the account 2 Cloudflare API token** (it was shared in chat with consent) once steps 14 to 16 are graded.
- Step 17 needs a resource plan: account 2 still has free D1 and Hyperdrive, but the Neon enterprise project is full (share `step-14` again, or delete an old graded branch only with the user's OK).

## Waiting on (the user)

- Sign up on steps 13 to 16 (Claude: user 1; ChatGPT: user 2), then say so, so Claude can seed.
- Screenshots for steps 13 to 16 (prompts in `MY-TODO.md`), then Practice and Reflection.
- Tags 13 to 16 (only after each step's screenshots, Practice and Reflection are committed), and Push origin.
- Defence videos for steps 4, 8, 10 and 15, at the end.
- Later: `ANTHROPIC_API_KEY` (steps 17 and 18), a custom domain (step 18), Actions secrets (step 18), Stripe test keys (step 20).

## Next session starts at

1. Read `journal/2026-12-09-steps-13-to-16.md` and `MY-TODO.md`. Check `git status`.
2. When the user says a step is signed up, run that step's seeding block from its NOTES (`db:seed` both emails, `db:make-dedicated` for user 2, `embed --production`; step 15 adds `db:seed-event-target`, step 16 `db:seed-injection`). Load `../.env.account2` first for steps 14 to 16.
3. As screenshots arrive, check each one (right step, tool actually called, right user), fill that step's Results lines in NOTES and commit.
4. Step 17 (testing and observability): settle the resource plan and the `ANTHROPIC_API_KEY` with the user, then copy step 16 by following "Copying a step" in `AGENTS.md`.

## Where to look

- `journal/`: session journals (latest: `2026-12-09-steps-13-to-16.md`; earlier: `2026-12-09-steps-10-to-12.md`)
- `MY-TODO.md`: the user's live checklist, with the screenshot prompts for steps 10 to 16 and how to connect ChatGPT
- `step-NN-*/NOTES.md`: per-step results, resources and prompts to try
- `step-16-security-hardening/SECURITY.md`: threat model, risks R1 to R8 and their tests
- `step-NN-*/TENANCY.md`: the tenancy design, accumulated per step
- `AGENTS.md`: the bootcamp rules, step list and "Copying a step"
