# learn-mcp (my fork of the CCDV-F Bootcamp Part I)

Last updated: 2026-12-08, ChatGPT for steps 1 to 3 done, two real users on step 7 (support session, no code changes)

## What this project is

My fork of `panaversity/learn-mcp`: 21 build steps of one remote MCP server for the fictional client Stockroom, on Cloudflare Workers, Neon, Better Auth and D1. Each step is a copy of the previous one in its own folder, deployed as its own Worker `learn-mcp-step-NN` with its own resources. The rules live in `AGENTS.md`, and every step's `README.md` is the spec.

## Standing rules

- Goal: finish steps 7 to 20 fast, at maximum-marks quality. Claude builds, tests, deploys after the tests pass, and commits each step itself (`step-NN: ...`, with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`). The user tags `step-NN-done` and pushes in GitHub Desktop. Claude pushes only when explicitly asked, and only to the fork's origin.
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
| 2026-12-08 | Deleted Neon branches `step-05-dev` and `step-06-dev` | Shared project branch limit; the user approved |
| 2026-12-08 | Widgets: Vite singlefile → `dist/widgets.generated.ts`; `pre*` npm scripts rebuild them | Worker and Vitest both import the HTML string |
| 2026-12-08 | Widget pages hold no data; versioned `ui://stockroom/v1/...` URIs | Same bytes for every company; hosts cache pages |
| 2026-12-08 | `registerAppTool({ registerTool }, ...)` with the logging wrapper | Widget tools are logged like the rest |
| 2026-12-08 | Widget size of about 460 KB (React + ext-apps' Zod) accepted, with a 600 KB test cap | Production mode doesn't shrink it; documented |
| 2026-12-08 | Step 7's live isolation test: user 1 creates an order today, and user 2 must not see it and has different settings. Not "Show order E-1" | E-1 is a test fixture only, and there is no lookup by reference (Claude) |
| 2026-12-08 | The currency setting is a preference only; prices stay in PKR | Documented as a limitation, not changed (Claude) |

## Current state

- **Live Workers** `learn-mcp-step-01` through `-09` at `https://learn-mcp-step-NN.osama-minhas333.workers.dev/mcp`. All answer 401 without a token.
- **Git:** main is pushed through the step 3 ChatGPT notes. Commits this session:
  - 0e7fa47: step 7 NOTES
  - 59966db: steps 1 to 3 ChatGPT
  - the step 3 menu note
  - the session-close commit (journal, MY-TODO, guide, this file; pushed only if the user asks)
- **Tags that exist:** `step-01-done`, `step-02-done`, `step-03-done`, `step-06-done`. Tags 01 to 03 point at commits from **before** the ChatGPT screenshots; moving them was offered but not decided.
- **Steps 1 to 3:** complete (Claude and ChatGPT screenshots, NOTES results). Grade estimate is 9 to 10 out of 10 each. The risk is the NOTES point: the reflections were written with Claude.
- **Steps 4 to 6:** only the ChatGPT screenshots and NOTES lines are missing, plus the step 4 defence video and tags 04 and 05. Steps 5 and 6 are already seeded for `osama.minhas333`.
- **Step 7 users (production):**
  - user 1 `osama.minhas333@gmail.com`, "Osama Minhas's company": shared tier, 141 orders, currency USD;
  - user 2 `armanbusinesses9@gmail.com`, "Arman Businesses's company": dedicated tier in `stockroom-enterprise`, 141 orders.
  - The old step 7 screenshots are untracked and must be retaken.
- **Emails (user decision, 2026-12-08):** in Claude, `osama.minhas333@gmail.com`; in ChatGPT, `armanbusinesses9@gmail.com`. These apply on every sign-in step, so seed both companies on each step.
  - Step 6: both seeded.
  - Step 5: Arman not seeded, because the `neondb_owner` password in `step-05/.dev.vars` is stale (`28P01`). The user must paste a fresh step-05 owner connection string into that file. Reading another step's credentials and `neonctl` were both blocked by the permission classifier, so don't retry them.
- **Steps 8 and 9:** no users or seeding yet.
- **Neon:** shared project `learn-mcp` and enterprise project `stockroom-enterprise`, with branches `step-NN` and `step-NN-dev` per step from step 7. **Hyperdrive:** two configs per step, caching off.
- **Test database:** the Docker container `learn-mcp-test-pg` (`pgvector/pgvector:pg16`, port 54329), started with `npm run test:db`. **CI:** `.github/workflows/step-08.yml` and `step-09.yml`.

## Live / urgent items

- Step 4's ChatGPT OAuth page gave `ERR_QUIC_PROTOCOL_ERROR` in Chrome. The server is fine (authorize returns 302). Suggested fixes: reload, `chrome://flags/#enable-quic` set to Disabled, or turn off the antivirus web shield or VPN. Not yet confirmed fixed.
- The widgets have not yet been seen rendering in Claude or ChatGPT (step 9).

## Waiting on (the user)

- ChatGPT screenshots for steps 4 to 6; the step 4 defence video; tags 04 and 05.
- The step 7 retake (prompts in `MY-TODO.md`), Practice and Reflection, and the tag.
- Steps 8 and 9 sign-ups. For step 8, two emails plus user 2's company name.
- The step 8 defence video; screenshots for steps 8 and 9; green Actions runs.
- A decision on moving tags 01 to 03 to the latest commit.
- Later: `ANTHROPIC_API_KEY` (steps 17 and 18), a custom domain (step 18), Actions secrets (step 18), Stripe test keys (step 20).

## Next session starts at

1. Read `journal/2026-12-08-chatgpt-steps-01-03-and-step-07-users.md` and `MY-TODO.md`. Check `git status`: the step 7 PNGs are untracked on purpose.
2. Help the user connect step 4 in ChatGPT. Ask whether the QUIC fix worked. Then do steps 5 and 6 (**Sign in** as user 1, not Create account).
3. As screenshots arrive, check each one (right step, tool actually called), fill that step's ChatGPT line in NOTES and commit.
4. Step 7 retake. Then fill the results in NOTES, commit the new PNGs and remind the user to tag.
5. Steps 8 and 9: once the emails arrive, run `npm run db:seed -- <email> --production`, `npm run db:make-dedicated -- <email> "<company>" --production` and (steps 8 and 9) `npm run embed -- --production`.
6. Then step 10 (Skills over MCP): copy step 9 by following "Copying a step" in `AGENTS.md`, with new D1, KV, Neon `step-10`/`step-10-dev` in both projects (check the branch limit first) and two Hyperdrive configs. Step 10 is a milestone, so it needs a defence video.

## Where to look

- `journal/`: session journals (latest: `2026-12-08-chatgpt-steps-01-03-and-step-07-users.md`; build record: `2026-12-08-steps-07-to-09.md`)
- `MY-TODO.md`: the user's live checklist, including how to connect ChatGPT
- `GUIDE-steps-01-09-remaining.md`: a detailed how-to for steps 1 to 9 (its status table is a morning snapshot)
- `step-NN-*/NOTES.md`: per-step results, resources and prompts to try
- `step-NN-*/TENANCY.md`: the tenancy design, accumulated per step
- `AGENTS.md`: the bootcamp rules, step list and "Copying a step"
