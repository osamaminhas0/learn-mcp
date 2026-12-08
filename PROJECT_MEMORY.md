# learn-mcp (my fork of the CCDV-F Bootcamp Part I)

Last updated: 2026-12-09, steps 10 to 12 built, tested, deployed and committed

## What this project is

My fork of `panaversity/learn-mcp`: 21 build steps of one remote MCP server for the fictional client Stockroom, on Cloudflare Workers, Neon, Better Auth and D1. Each step is a copy of the previous one in its own folder, deployed as its own Worker `learn-mcp-step-NN` with its own resources. The rules live in `AGENTS.md`, and every step's `README.md` is the spec.

## Standing rules

- Goal: finish steps 7 to 20 fast, at maximum-marks quality. Claude builds, tests, deploys after the tests pass, and commits each step itself (`step-NN: ...`, with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`). The user tags `step-NN-done` and pushes in GitHub Desktop. Claude pushes only when explicitly asked, and only to the fork's origin.
- **Division of work (user, 2026-12-09):** the user does only the screenshots, Practice and Reflection; Claude does everything else in a step. After building, Claude gives the user the Claude and ChatGPT screenshot prompts. Defence videos are recorded at the end, so leave them marked pending.
- Never open PRs to `panaversity/learn-mcp`. Never edit any bootcamp `README.md` (exclude it from bulk sed or copies).
- Secrets never go in chat. Tokens go only in the git-ignored `.env` or `.dev.vars`. Mask connection strings and never print them. Never commit `.env`, `.dev.vars` or `dist/`.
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
| 2026-12-08 | `compatibility_date` = today in UTC (2026-12-08 for steps 10 to 12) | workerd rejects a local date ahead of UTC |

## Current state

- **Live Workers** `learn-mcp-step-01` to `-12` at `https://learn-mcp-step-NN.osama-minhas333.workers.dev/mcp`. All answer 401 without a token.
- **Steps 1 to 9:** complete (screenshots, NOTES, Practice and Reflection), per the user on 2026-12-09.
  - Tags exist for 01, 02, 03 and 05 to 09.
  - `step-04-done` is missing.
  - A stray tag `step-08-donee` (typo) exists.
- **Steps 10 to 12:** code, tests, deploy, NOTES, TENANCY and CI are done and committed:
  - step 10: commit 8da230a, 151 tests;
  - step 11: commit b9c0073, 166 tests;
  - step 12: commit 29cc3e1, 179 tests.

  **No users or seeding yet.** Results, Practice and Reflection are placeholders. The step 10 defence video is pending.
- **Git:** main is ahead of origin by the step 10 to 12 commits and the session-close commit. Not pushed.
- **Cloud usage, free plans:**
  - Hyperdrive: 10 of 10 configs.
  - D1: 9 of 10.
  - Neon shared project `learn-mcp`: branches up to `step-11` (step 12 has none of its own).
  - Neon enterprise project `stockroom-enterprise`: branches `step-07` to `step-11`; `step-11` is unused.
- **Step 12 resources:** queue `learn-mcp-step-12-order-imports` and DLQ `learn-mcp-step-12-order-imports-dlq`, both consumed in the same Worker. Migration 0010 is applied to the step-11 shared and step-10 enterprise branches.

## Live / urgent items

- **Step 13 will use the last free D1**, and there is no free Hyperdrive config left. Before step 13, show the user the options (share, or delete an old step's resources; see `docs/costs-and-cleanup.md`) and get a decision.

## Waiting on (the user)

- Sign up on steps 10, 11 and 12 (Claude: user 1; ChatGPT: user 2), then say so, so Claude can seed.
- Screenshots for steps 10 to 12 (prompts in `MY-TODO.md`), then Practice and Reflection.
- Tags 04, 10, 11 and 12, and Push origin.
- Defence videos for steps 4, 8 and 10, at the end.
- Later: `ANTHROPIC_API_KEY` (steps 17 and 18), a custom domain (step 18), Actions secrets (step 18), Stripe test keys (step 20).

## Next session starts at

1. Read `journal/2026-12-09-steps-10-to-12.md` and `MY-TODO.md`. Check `git status`.
2. When the user says a step is signed up, in that step folder run:
   - `npm run db:seed -- <email> --production` for both emails;
   - `npm run db:make-dedicated -- armanbusinesses9@gmail.com "Arman Businesses's company" --production`;
   - `npm run embed -- --production`.
3. As screenshots arrive, check each one (right step, tool actually called, right user), fill that step's Results lines in NOTES and commit.
4. Step 13 (Cloudflare Workflows): settle the resource plan with the user first, then copy step 12 by following "Copying a step" in `AGENTS.md`.

## Where to look

- `journal/`: session journals (latest: `2026-12-09-steps-10-to-12.md`; earlier: `2026-12-08-steps-07-to-09.md`)
- `MY-TODO.md`: the user's live checklist, with the screenshot prompts for steps 10 to 12 and how to connect ChatGPT
- `step-NN-*/NOTES.md`: per-step results, resources and prompts to try
- `step-NN-*/TENANCY.md`: the tenancy design, accumulated per step
- `AGENTS.md`: the bootcamp rules, step list and "Copying a step"
