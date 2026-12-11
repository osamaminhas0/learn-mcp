# 2026-12-11: grading audit of steps 1 to 21, v3 tags

The user asked for one more audit of all 21 steps against the rubric (`SUBMITTING.md`
section 9), aiming at 9.7/10 or better: grade the fork now with evidence, name the
"danger zones" where marks could be lost, fix everything except the videos, remove
anything that could confuse the grader, then commit, tag and push, and compare the
grades before and after.

## How the audit was done

Each rubric criterion was checked against something that can be re-run, not against
earlier notes:

- **Servers:** every step's `/mcp` was called live: steps 1 to 3 answer `tools/list`
  (200), steps 4 to 21 answer 401 without a token.
- **Tests:** `npm run typecheck` and `npm test` in all 21 steps (3, 6, 10, 32, 38, 81,
  120, 136, 145, 155, 174, 193, 210, 230, 257, 309, 359, 362, 395, 417 and 203 tests).
- **Secrets:** tracked files and the whole git history scanned for connection strings
  with passwords, Stripe keys, webhook secrets, auth secrets and API tokens: none.
- **Checklists:** each step's submission checklist was read and every file it names
  checked (TENANCY, retrieval evals in CI, SECURITY, ARCHITECTURE and its check, the
  manual eval pass, DISTRIBUTION, CLIENT, the step 21 NOTES sections).
- **Fork:** 0 commits behind `panaversity/learn-mcp`.
- **What the grader reads:** every tag listed with its target, then the rule in
  `SUBMITTING.md` section 6 ("the grader reads the highest version") applied to it.

## What was found, and what was done

1. **The grader would have read old code (the biggest risk).** `step-01-done-v2` to
   `step-20-done-v2` (on `ecd0c1e`) outranked the `step-NN-done` tags moved to `7c5d5b7`
   that morning. At `ecd0c1e`, steps 15 to 19 fail typecheck and steps 7 to 21 have no
   "How to run it" in NOTES. Moving a base tag can't fix a "highest version" rule, so
   new tags `step-01-done-v3` to `step-20-done-v3` and `step-21-done-v2` were made on
   `c3b5235`, the audited commit. Nothing was moved or deleted except the typo tags.
2. **Copied docs named another step's resources.** TENANCY.md in steps 13 to 20 still
   named step 12's Neon branch, Hyperdrive config and dead-letter queue (steps 7 to 12
   had smaller slips: deleted `-dev` branches, wrong migration counts, a garbled
   sentence). Each now names the step's own resources, taken from its NOTES and config.
3. **Steps 19 and 20 carried step 18's release history as their own** (the practice
   rollback and the 2026-12-09 incident), and their eval-gate record is still step 18's.
   The history now points to step 18. A note says plainly that 1.2.0 and 1.3.0 were
   deployed by hand and that the gate would block them until the manual pass is re-run
   on their staging. Writing it honestly was chosen over re-running the gate, which
   needs the user to run 30 prompts in two clients per step.
4. **A flaky test.** The data-matrix test took 5.01 s in steps 17 and 18 on this laptop
   and failed on Vitest's 5 s default, with every assertion passing. Steps 6 to 21 now
   allow 30 s per test; 17 and 18 re-ran green (359 and 362).
5. **Privacy.** The two sign-in emails were in 19 public files. They are placeholders
   now; the real values are in Claude's private memory. Git history still has them
   (no history rewrite).
6. **Clutter that contradicts the state.** `GUIDE-steps-01-09-remaining.md` still showed
   screenshots and tags as missing, and `HANDOFF.md` described starting step 17. Both
   were removed; `MY-TODO.md` now holds only what is left, and `GRADING-INDEX.md` gives
   the grader one page: the tag to read, each step's URL, tests, screenshots and evidence.
7. **Consistency.** One NOTES header format; one obvious "paste the link here" line for
   each defence (and the step 21 demo); copied SECURITY, ARCHITECTURE and DASHBOARD
   titles say which step they come from; step 4's template comment removed.
8. **Typo tags** `step-08-donee` (origin, was on `eb4ecfe`) and `step-11-done,` (local,
   was on `055a5aa`) were deleted, at the user's request to remove anything that could
   confuse the grader.

## Pushing without setting off the deploy pipelines

Steps 18 to 21 have deploy-on-push workflows that use repo-wide secrets, and steps 18
and 19 run on a different Cloudflare account. A doc fix pushed to main would start those
deploys and could leave red runs on the final commit. So:

- `step-21-done-v2` was pushed **alone**: a tag push runs every step's workflow (path
  filters don't apply to tags) but only the test jobs (the deploy jobs need `main`).
- The 20 v3 tags were pushed in **one batch**: GitHub creates no events when more than
  three tags arrive at once, so no duplicate runs.
- The journal and memory commit on top carries `[skip ci]`, so the push to main starts
  no deploy.

## Left alone on purpose

- **The Cloudflare CLI (`cf`) conversion:** AGENTS.md now prefers `cf` over Wrangler.
  Converting 21 deployed, graded steps two days before the deadline means a new build
  path for every live Worker, so the risk outweighs the mark. Still a low danger zone.
- **Reflections, practice answers, NOTES voice:** the user's own work. Eight
  reflections say nothing was hard (steps 1, 7, 8, 12, 13, 15, 17, 20); `MY-TODO.md`
  points this out without suggesting words.
- **Screenshots were not re-opened** this session; earlier sessions checked each one
  against the database.
- **The step 21 run on `main` (`208a1b7`)** that waited for production approval is now
  `completed, success`: someone approved it during the session.

## Grades (my estimate with the published rubric)

| | Steps 1 to 20 average | Step 21 | Overall /1000 | With the demo added back |
| --- | ---: | ---: | ---: | ---: |
| Before | 9.50 | 18.9/20 | 950 | 955 |
| After | 9.81 | 18.9/20 | 978 | 982 |

The per-step tables and the evidence for each deduction are in the chat summary of this
session. They are estimates: the AI Examination Board's grader pack is private.

## Where the next session starts

1. The user records the six defence videos and the step 21 demo, and sends the links.
2. Claude puts each link on its NOTES line, commits, tags the next version
   (`step-04-done-v4`, ... `step-21-done-v3`), pushes the tags (one alone first, for a
   CI run, then the rest together) and the main branch with `[skip ci]`.
3. The user updates the submission form (last step 21, the step 21 URL, the step 21
   defence link) before Sunday 13 December 2026, 11:59 PM PKT.
