# 2026-12-11: final review of steps 1 to 21 before submission

The user asked for a deep review of all 21 steps against the grading rubric
(`SUBMITTING.md` section 9), with every remaining item done except the defence and demo
videos, and the result committed, tagged `step-21-done` and pushed. They went to sleep
partway through and set the limits: push only when tests pass, no force-push, no history
rewrites, no production deploys, no secrets in commits.

## What was found

- **45 unpushed commits** (all step 21) and no `step-21-done` tag.
- **Typecheck failed in steps 15 to 19** while their tests passed. The 2026-12-10 audit
  fix gave one import test both an options object and a trailing timeout (four
  arguments, TS2554). Vitest ran it, so `npm test` stayed green and nobody noticed; CI
  would have caught it, but Actions hasn't run on the fork since 2026-12-09.
- **Step 21 code review:** three real bugs (a failed or stopped PO Workflow run never
  restarted on re-approval; an unreachable import queue left an import `running`
  forever; the idempotency check matched an already-received PO). Two lower findings
  were deferred because fixing them changes tool descriptions, which would invalidate
  the recorded eval fingerprint the release gate checks.
- **Docs:** steps 7 to 21 had no "How to run it" in NOTES (the rubric's NOTES mark asks
  for it); copied TENANCY, SECURITY, OBSERVABILITY, RELEASE and TEST-PLAN files in steps
  13 to 20 still named the step they were copied from; step 21 lacked release/rollback,
  observability and changelog documents, said 25 tools (it has 22) and had a wrong seed
  command; steps 4 and 8 had no place for the defence link; NOTES test-count headings
  were the counts from before the audit fixes.

## What was done, and why

- Fixed the four-argument test in steps 15 to 19 (one 30 s timeout). Typecheck and tests
  now pass in all 21 steps: 3, 6, 10, 32, 38, 81, 120, 136, 145, 155, 174, 193, 210,
  230, 257, 309, 359, 362, 395, 417 and 203 tests.
- Step 21 release 1.3.1: the three fixes, each with a regression test. Tool shapes and
  descriptions are unchanged, so `tools/list` and the eval gate's fingerprint still
  match. **Not deployed:** the user ruled out production deploys tonight, and a practice
  rollback on staging had already been refused by the permission classifier as
  destructive. CHANGELOG.md says plainly that the live Workers still run 1.3.0.
- Step 21 docs: RELEASE.md (gates, canary, rollback, citing step 18's recorded practice
  rollback rather than inventing one), OBSERVABILITY.md, CHANGELOG.md, and a NOTES table
  mapping every Core row to code and proof.
- "How to run it" sections for steps 7 to 21, generated from each step's own
  `package.json` (so no command is listed that the step doesn't have) and then
  hand-checked; test headings now show both the built and the current count rather than
  silently replacing history.
- Regenerated `worker-configuration.d.ts` files were reverted, not committed: step 20's
  had picked up the real Stripe test price IDs from the local environment, while the
  committed file keeps placeholders.

## Left alone on purpose

- **Practice answers and reflections** are the user's own work. Step 16's reflection
  still says fixes are pending (they are done), and step 20's is short; only the user
  may change them.
- **Old `step-NN-done` tags** pointed at pre-audit code overnight, because moving them
  needs a force-push, which the user had ruled out. In the morning the user asked in
  words to move them, so `step-01-done` to `step-20-done` were re-tagged on `7c5d5b7`
  (the same commit as `step-21-done`) and pushed as tags only. Each tag's message
  records where it first pointed, and those commits are all in main's history.
  Stray tags `step-08-donee` (origin) and `step-11-done,` (local) still stay.
- **Wrangler, not the `cf` CLI:** AGENTS.md now prefers `cf`, but converting 21 working,
  graded steps the night before submission was judged riskier than the mark it might
  earn.
- `tmp/` at the repo root appeared during the session and is not this session's work;
  it is untracked and was not committed.

## Where the next session starts

1. The user records the defence videos (steps 4, 8, 10, 15, 18, 21) and the step 21
   demo video, and adds their links to each step's NOTES ("Defence video" sections).
2. The user enables GitHub Actions on the fork (Actions tab) so CI runs again.
3. The user updates the submission form: last step 21,
   `https://learn-mcp-step-21.osama-minhas-3.workers.dev/mcp`.
4. Optional, only if the user asks: deploy step 21 1.3.1 through staging, the staging
   check and the release gate, then production.
