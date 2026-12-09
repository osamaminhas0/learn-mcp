# 2026-12-09: Handoff after steps 1 to 16 (switching Claude accounts)

The user's Claude account hit its usage limit. They are moving to another Claude account and will continue from step 17 there. No code changed in this session. It checked every handoff file made so far and brought them up to date, so the next session can start without this conversation.

## What exists (steps 1 to 16, all complete except the defence videos)

| Step | Final commit (tag) | Tests | What it adds | Account |
| --- | --- | --- | --- | --- |
| 01 hello world | `8651958` | – | Minimal MCP server on Workers, `createMcpHandler` | 1 |
| 02 tool design | `8651958` | – | Notes tools in KV, `DESIGN.md` review | 1 |
| 03 resources and prompts | `8651958` | 10 | Note resources, `summarize_notes` prompt | 1 |
| 04 auth | `8651958` | 32 | Better Auth OAuth + D1, organizations and roles | 1 |
| 05 relational DBs | `8651958` | 35 | Neon sales DB in 3NF, read-only schema tools | 1 |
| 06 Neon production | `deef0c2` | 77 | Hyperdrive, least-privilege role, paging, write tools, forced RLS | 1 |
| 07 multi-tenancy | `864745b` | 116 | Shared tier (RLS) + dedicated tier (`stockroom-enterprise`), tenant router | 1 |
| 08 pgvector | `a73e34d` | 132 | bge-m3 search that cites or abstains, retrieval set in CI | 1 |
| 09 MCP Apps | `0eb9cbe` | 141 | Three React widgets, `ui://stockroom/v1/...` | 1 |
| 10 skills | `a987c9a` | 151 | Shared + per-company skills, `cacheScope: "private"` | 1 |
| 11 Durable Objects | `ec92e36` | 166 | Per-user draft, rate limit, submit lock | 1 |
| 12 Queues | `6ebeccb` | 179 | Bulk import, idempotent consumer, DLQ | 1 |
| 13 Workflows | `136365a` | 194 | Sales report Workflow with approval wait | 1 |
| 14 Tasks | `9559b27` | 210 | MCP Tasks backed by the step 13 Workflow, two-call fallback | 2 |
| 15 Events | `20e1ff6` | 236 | Event outbox, `order.created`, `sales.threshold_reached` | 2 |
| 16 security | `6ccf29a` | 283 | Scopes, sealed confirmations, audit log, injection fencing, `SECURITY.md` | 2 |

"Account 1" is Cloudflare subdomain `osama-minhas333`, "account 2" is `osama-minhas-2`. Every step has screenshots, NOTES Results, the user's own Practice and Reflection, and a pushed `step-NN-done` tag. Steps 1 to 5 share one tag commit (`8651958`) because their tags were set after the ChatGPT screenshots.

The per-step "why" is in the earlier journals (steps 7 onward) and in each step's `NOTES.md` and `TENANCY.md`. Steps 1 to 6 were built on 2026-12-07 and 12-08, before the journal habit started; their record is git history and their `NOTES.md`.

## Decisions this session and why

- **One handoff entry point: `HANDOFF.md` at the repo root.** `PROJECT_MEMORY.md` already loads into every session through `CLAUDE.md`, but the user asked for a handoff they can open themselves. `HANDOFF.md` holds the things only a human needs to do on the new account (the first prompt to paste, what to log in to). It points to `PROJECT_MEMORY.md` for state instead of repeating it, so the two can't drift.
- **`GUIDE-steps-01-09-remaining.md` is marked as a historical snapshot.** Its status table (2026-12-08 morning) shows most screenshots missing, which is no longer true. A stale table read by a new session would send it back to finished work. It is kept because its how-to sections are still useful.
- **What survives an account switch, and what doesn't.** A Claude account switch on the same computer keeps everything: the repo, the git-ignored `.env`/`.dev.vars`/`.env.account2` files, `wrangler login`, the global `~/.claude/CLAUDE.md` and the auto-memory in `~/.claude/projects/...`. Only the conversation is lost, and the journals and `PROJECT_MEMORY.md` replace it. A switch to **another computer** loses the git-ignored secret files and the Docker test database; those must be recreated (see `HANDOFF.md`).

## Unfinished (unchanged by this session)

- Defence videos for steps 4, 8, 10 and 15 (the user, at the end).
- Submission form: last step 16, `https://learn-mcp-step-16.osama-minhas-2.workers.dev/mcp`.
- Roll the account 2 Cloudflare API token after grading.
- Stray tags `step-08-donee` (also on origin) and `step-11-done,` (local only).

## Next session starts at

Step 17 (testing and observability), on Cloudflare account 2:

1. Read `HANDOFF.md`, `PROJECT_MEMORY.md`, this journal and `MY-TODO.md`. Run `git status` and `git log --oneline -3`.
2. Settle with the user: the resource plan (account 2 has free D1 and Hyperdrive; the Neon enterprise project is at 10 of 10 branches, so share `step-14` again or delete an old graded branch only with the user's OK), and `ANTHROPIC_API_KEY` put by the user into `step-17-testing-and-observability/.env` (never in chat) for the eval script.
3. Copy step 16 by "Copying a step" in `AGENTS.md`, with `set -a; . ../.env.account2; set +a` before wrangler. Step 17 also adds `ARCHITECTURE.md` and `scripts/check-architecture.sh`.
