# My to-do list (only what is left for me)

Updated 2026-12-13, with the video links in. Everything is built, tested, deployed and
documented: see [GRADING-INDEX.md](GRADING-INDEX.md). Left for me: the form (section 3) and the
clean-up after grading.

## 0. New on 2026-12-12 (do these first)

- [x] **Sign in the `claude` command once.** Done 2026-12-12: the evals ran, the gate passed,
      and steps 18 (1.1.2), 19 (1.2.1) and 20 (1.3.1) are in production.
- [x] **Allow Claude to run `npm run check:live-rls`** in step 21. Done 2026-12-12: passed
      on production, 15 of 15 company tables; the result is in step 21's NOTES.
- [x] **Retake step 18's row 6 in Claude.** Done 2026-12-12: `compare_designs` was called,
      confirmed in the audit log; step 18's NOTES has it (`claude-row-6.png`).
- [x] **Reflections in my own words.** Done 2026-12-13 for steps 2 to 21. Optional: step 1's
      still says nothing was tough.
- [x] **New tags** `step-01-done-v5` to `step-20-done-v5` and `step-21-done-v4`.
- [ ] **Look at Neon's usage once** (console.neon.tech, each project, compute hours this
      month). The project behind steps 17 to 20 was the one running out. If one is close to
      100, tell Claude before the grading.

## 1. Videos (recorded; links in NOTES on 2026-12-13)

| Step | Video | Link |
| --- | --- | --- |
| 4 | Defence | https://youtu.be/BqVdUbmLCqQ |
| 8 | Defence | https://youtu.be/vm9cmXtWP2A |
| 10 | Defence | https://youtu.be/ed-ko-fYGUQ |
| 15 | Defence | https://youtu.be/fk1QVRLWlpo |
| 18 | Defence | https://youtu.be/Ir9ZQQoIHYc |
| 21 | Defence | https://youtu.be/Hkhj4cN2Wqg |
| 21 | Demo (for a client) | https://youtu.be/2tKV6nEWUpc |

- [x] **Every link opens without signing in.** Checked 2026-12-13, all seven.
- [ ] **Optional: cut about 25 seconds from the step 8 defence.** It is 5:21 and the limit is
      five minutes. YouTube Studio's editor (Trim) keeps the same link.

## 2. Tags and push

- [x] New tags on the commit with the links: `step-01-done-v6` to `step-20-done-v6` and
      `step-21-done-v5` (all steps, because the new reflections are later than the v5 tags).
      Pushed 2026-12-13; all 14 CI runs passed.
- [x] Newest tags, with every screenshot in its step's `screenshots/` folder:
      `step-01-done-v7` to `step-20-done-v7` and `step-21-done-v6` (2026-12-13).

## 3. Submission form (before Sunday 13 December 2026, 11:59 PM PKT)

[https://forms.gle/u1m8F7UjDJxk3J9M6](https://forms.gle/u1m8F7UjDJxk3J9M6): fork URL, last
step **21**, live URL `https://learn-mcp-step-21.osama-minhas-3.workers.dev/mcp`, and the
step 21 defence video link, `https://youtu.be/Hkhj4cN2Wqg`.

## 4. GitHub Actions approvals

When a step 21 run on `main` waits for the `production` approval, **approve** it or leave
it, but don't **reject** it: a rejected deployment marks the run as failed. (The run for
`208a1b7` was approved on 2026-12-11 and is green.)

## 5. After grading

- Roll the Cloudflare API tokens of accounts 2 and 3 (they were shared with Claude):
  Cloudflare dashboard → My Profile → API Tokens → Roll, then put the new ones in
  `.env.account2` and `.env.account3` (never in chat).
- Then the Workers, Neon branches and D1 databases can be deleted
  ([docs/costs-and-cleanup.md](docs/costs-and-cleanup.md)).

## If I change Claude account or computer

- **Same computer:** nothing is lost. Open Claude Desktop, **Code** tab, folder
  `Documents\GitHub\learn-mcp`. Docker Desktop must be running for the local tests.
- **Another computer:** copy the git-ignored files myself (USB or a password manager,
  never chat or email): `.env.account2` and `.env.account3` at the root, and each step's
  `.dev.vars` and `.env`. Then `npx wrangler login` once, and `npm run test:db` in a step
  folder to recreate the test database.
- **First prompt:** "Ye meri learn-mcp fork hai. PROJECT_MEMORY.md aur MY-TODO.md parho,
  git status check karo, aur jo reh gaya hai wo batao."
