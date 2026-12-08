# learn-mcp (my fork of the CCDV-F Bootcamp Part I)

Last updated: 2026-12-08, steps 7 to 9 built (multi-tenancy, pgvector search, MCP Apps widgets)

## What this project is

My fork of `panaversity/learn-mcp`: 21 build steps of one remote MCP server for the fictional client Stockroom, on Cloudflare Workers, Neon, Better Auth and D1. Each step is a copy of the previous one in its own folder, deployed as its own Worker `learn-mcp-step-NN` with its own resources. The rules live in `AGENTS.md`, and every step's `README.md` is the spec.

## Standing rules

- Goal: finish steps 7 to 20 fast, at maximum-marks quality. Claude builds, tests, deploys after the tests pass, and commits each step itself (`step-NN: ...`, with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`). The user tags `step-NN-done` and pushes in GitHub Desktop. Claude pushes only when explicitly asked, and only to the fork's origin.
- Never open PRs to `panaversity/learn-mcp`. Never edit any bootcamp `README.md` (exclude it from bulk sed or copies).
- Secrets never go in chat. Tokens go only in the git-ignored `.env` or `.dev.vars`. Mask connection strings and never print them. Never commit `.env`, `.dev.vars` or `dist/`.
- **The practice answers, reflections and defence videos are the user's own work.** Claude never writes them, never supplies answers to copy, never writes a defence script, and never commits edits that strip a disclosure so that its work looks like the user's. Leave Practice and Reflection as placeholders.
- Don't type passwords or create accounts for the user. Ask before deleting cloud resources.
- Reply in short Roman Urdu or simple English when the user writes in Roman Urdu.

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

## Current state

- **Live Workers** `learn-mcp-step-01` through `-09` at `https://learn-mcp-step-NN.osama-minhas333.workers.dev/mcp`. All answer 401 without a token.
- **Commits:** step 7 6411297, step 8 7c598ee (132 tests), step 9 1d97c7e (139 tests). Everything is pushed (main = origin/main).
- **Neon:** shared project `learn-mcp` and enterprise project `stockroom-enterprise`, with branches `step-NN` and `step-NN-dev` per step from step 7.
- **Hyperdrive:** two configs per step, caching off.
- **Test database:** the Docker container `learn-mcp-test-pg` (`pgvector/pgvector:pg16`, port 54329), started with `npm run test:db`.
- **CI workflows:** `.github/workflows/step-08.yml` and `step-09.yml`.
- **Step 9 tools:**
  - widget tools: `list_orders` (orders table), `get_sales_summary` (chart) and `open_order_form` (form, which calls `create_order`)
  - other tools: `describe_schema`, `answer_business_question`, `compare_designs`, `create_order`, members and settings tools, `search_sales_policy`, `find_products`, `add_policy_document`
- **Tags that exist:** `step-01-done`, `step-02-done`, `step-03-done`, `step-06-done`.
- **Steps 1–6 NOTES:** the user removed the "filled from the answer key / written with Claude" disclosure lines and committed and pushed that themselves (Claude declined).

## Live / urgent items

- The widgets have not yet been seen rendering in Claude or ChatGPT.
- Steps 7 to 9 have no seeded user data yet, so the servers show empty companies until the user signs up.

## Waiting on (the user)

- Sign-up emails for user 1 and user 2, plus user 2's company name, for steps 7, 8 and 9. Then Claude runs `db:seed -- <email> --production`, `db:make-dedicated` and `embed -- --production`.
- Screenshots `claude.png` and `chatgpt.png` for steps 1 to 9 (ChatGPT is required).
- Defence videos for step 4 and step 8 (milestones; later 10, 15 and 18).
- Practice and reflection for steps 7 to 9; tags 04, 05, 07, 08 and 09.
- Later: `ANTHROPIC_API_KEY` (steps 17 and 18), a custom domain decision (step 18), GitHub Actions secrets (step 18), Stripe test keys (step 20). Each goes only in `.env` or `.dev.vars`.

## Next session starts at

1. Read `journal/2026-12-08-steps-07-to-09.md` and `MY-TODO.md`. Check `git status` and confirm the test database container is running.
2. Start step 10 (Skills over MCP): copy step 9 by following "Copying a step" in `AGENTS.md`. Exclude README.md, NOTES.md, node_modules, .wrangler, dist, .dev.vars and .env.
3. New resources: D1 `learn-mcp-step-10-auth` (apply the migration remotely), KV, Neon branches `step-10` and `step-10-dev` in both projects (check the branch limit first, and ask before deleting), and two Hyperdrive configs. Set a new `BETTER_AUTH_SECRET` for both local and production. Set `compatibility_date` to today in UTC.
4. Build to the step 10 README, test, deploy, write NOTES (with Practice and Reflection placeholders), update MY-TODO, and commit.
5. Then continue with steps 11 to 20 in order.

## Where to look

- `journal/`: session journals (start with `2026-12-08-steps-07-to-09.md`)
- `MY-TODO.md`: the user's checklist of things only they can do
- `step-NN-*/NOTES.md`: per-step results, resources and prompts to try
- `step-NN-*/TENANCY.md`: the tenancy design, accumulated per step
- `AGENTS.md`: the bootcamp rules, step list and "Copying a step"
