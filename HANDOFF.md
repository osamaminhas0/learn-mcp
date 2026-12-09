# Handoff: continue this fork in a new Claude account

Updated 2026-12-09, after steps 1 to 16 were finished, tagged and pushed. Current state, rules and decisions are in `PROJECT_MEMORY.md` (it loads into every Claude session automatically through `CLAUDE.md`). This file is only what **you** do to start again.

## 1. Before the first message (same computer)

Nothing is lost when you change Claude accounts on this computer: the repo, the secret files, `wrangler login` and Claude's memory files all stay. Just check:

- [ ] GitHub Desktop shows `learn-mcp` on `main`, with nothing to commit. It will show the handoff commits as not pushed: that is on purpose, they stay on this computer only.
- [ ] Docker Desktop is running (local tests use the container `learn-mcp-test-pg`).
- [ ] Open Claude Desktop with the new account, **Code** tab, folder `Documents\GitHub\learn-mcp`.

## 1b. Only if you move to another computer

These files are git-ignored, so they are **not** in GitHub. Copy them yourself (USB or a password manager, never chat or email):

- `.env.account2` (repo root): Cloudflare account 2 token and account ID.
- `step-NN-*/.dev.vars` and `step-NN-*/.env` for steps 4 to 16.
- Then run `npx wrangler login` once, and `npm run test:db` in a step folder to recreate the Docker test database.

## 2. First prompt to paste in the new account

```text
Ye meri learn-mcp fork hai. Pehle HANDOFF.md, PROJECT_MEMORY.md, journal/2026-12-09-handoff-steps-01-to-16.md aur MY-TODO.md parho, git status check karo. Steps 1 se 16 complete hain. Ab step 17 (testing and observability) shuru karna hai, account 2 par. Kuch bhi banane se pehle resource plan (Neon branches, D1, Hyperdrive) aur ANTHROPIC_API_KEY ke bare mein mujh se pooch lo. Commit tum karo, tag aur push sirf jab main kahun.
```

## 3. What you will be asked for at step 17

- **`ANTHROPIC_API_KEY`**: you paste it into `step-17-testing-and-observability/.env` yourself (Claude creates the file with an empty line for it). Never paste it in chat.
- **Neon:** the enterprise project is full (10 of 10 branches). Answer "share step-14" (simplest) or name a graded branch Claude may delete.

## 4. Still on your list

See `MY-TODO.md`: defence videos (steps 4, 8, 10, 15), the submission form update (last step 16), rolling the account 2 API token after grading, and the two stray tags.
