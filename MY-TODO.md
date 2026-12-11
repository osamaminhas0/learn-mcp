# My to-do list (only what is left for me)

Updated 2026-12-11, after the last audit of steps 1 to 21. Everything else is built,
tested, deployed, documented, committed, tagged and pushed: see
[GRADING-INDEX.md](GRADING-INDEX.md). Only the videos, the form and the clean-up after
grading are mine.

## 0. New on 2026-12-12 (do these first)

- [ ] **Sign in the `claude` command once:** `claude auth login` in a terminal, finish in
      the browser. Then Claude can run the evals without an API key and release step 18's
      fix (1.1.2) to production through the gate (steps 19 and 20 the same).
- [ ] **Allow Claude to run `npm run check:live-rls`** in step 21 (reads the real Neon
      catalog, changes nothing), so its result can go in NOTES.
- [ ] **Retake step 18's row 6 in Claude** after the production release: "Why did the old
      flat sales spreadsheet give contradictory answers?" must call `compare_designs`.
- [ ] **Reflections in my own words.** `REFLECTIONS-AND-CLIENT-DRAFT.md` at the root is a
      draft written by a tool, not by me: don't paste it. Use it only as a list of facts,
      and keep it out of git.
- [ ] **Decide on new tags** (`step-NN-done-v4`, `step-21-done-v3`) once the above is done,
      so the grader reads the new commits; then update `GRADING-INDEX.md`.

## 1. Record the videos (the only work left)

| Step | Video | Length | Where the link goes |
| --- | --- | --- | --- |
| 4 | Defence | up to 5 min | `step-04-auth/NOTES.md`, section **Defence video** |
| 8 | Defence | up to 5 min | `step-08-semantic-search-pgvector/NOTES.md`, **Defence video** |
| 10 | Defence | up to 5 min | `step-10-skills-over-mcp/NOTES.md`, **Defence video** |
| 15 | Defence | up to 5 min | `step-15-events/NOTES.md`, **Defence video** |
| 18 | Defence | up to 5 min | `step-18-deploy-and-test/NOTES.md`, **Defence video** |
| 21 | Defence | up to 10 min | `step-21-capstone-mcp-app/NOTES.md`, **Demo and defence videos** |
| 21 | Demo (for a client, not the grader) | up to 3 min | same section, the **Demo video** line |

- Each defence covers the four things in `SUBMITTING.md` section 10: it works (under a
  minute), one tool end to end in the code at the tag, one tenant-isolation decision and
  the test that proves it, and one change I made to what Claude proposed.
- Talk, don't read a script. A defence is pass or fail, and a milestone step does not pass
  without one.
- Upload as **unlisted** (YouTube unlisted, Loom, or Google Drive "anyone with the link"),
  and open each link in a private window to check it plays without signing in.
- Paste each link on its `_pending: ..._` line.

## 2. After the links are in

Easiest: send the links to Claude ("ye rahe video links, NOTES mein daal do, commit, naye
tags bana kar push karo"). Claude adds them, commits, makes the next tag version for each
milestone step (the grader reads the highest version of each step's tag) and pushes.

By hand instead: commit in GitHub Desktop, then in **History** right-click the commit,
**Create Tag…** `step-04-done-v4` (and the same for 8, 10, 15 and 18, and
`step-21-done-v3`), then **Push origin**.

## 3. Submission form (before Sunday 13 December 2026, 11:59 PM PKT)

[https://forms.gle/u1m8F7UjDJxk3J9M6](https://forms.gle/u1m8F7UjDJxk3J9M6): fork URL, last
step **21**, live URL `https://learn-mcp-step-21.osama-minhas-3.workers.dev/mcp`, and the
step 21 defence video link.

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

## 6. Optional, in my own words only

The NOTES point asks for three reflection lines: what I learned, what was hard **and how I
got past it**, and what I will learn next. Where my line says "nothing was hard" or "no
major blocker" (steps 1, 7, 8, 12, 13, 15, 17 and 20), naming one real difficulty and what
I did about it makes the line stronger. Claude does not write these.

## If I change Claude account or computer

- **Same computer:** nothing is lost. Open Claude Desktop, **Code** tab, folder
  `Documents\GitHub\learn-mcp`. Docker Desktop must be running for the local tests.
- **Another computer:** copy the git-ignored files myself (USB or a password manager,
  never chat or email): `.env.account2` and `.env.account3` at the root, and each step's
  `.dev.vars` and `.env`. Then `npx wrangler login` once, and `npm run test:db` in a step
  folder to recreate the test database.
- **First prompt:** "Ye meri learn-mcp fork hai. PROJECT_MEMORY.md aur MY-TODO.md parho,
  git status check karo. Ye rahe video links: ..."
