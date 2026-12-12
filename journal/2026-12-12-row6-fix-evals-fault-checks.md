# 2026-12-12: step 18 row 6 fixed, evals without an API key, fault checks

A review of steps 1 to 21 against the rubric in `SUBMITTING.md` (section 9) left a short
list of gaps that code could close before the deadline (Sunday 2026-12-13, 11:59 PM PKT).
The user chose the safe set: nothing that reshapes a tool or splits `server.ts` before
grading. This session did that set.

## What was built

1. **Step 18 test plan row 6** (`compare_designs`). In Claude, "why did the old flat
   spreadsheet give contradictory answers?" went to `describe_schema` or
   `answer_business_question`. Fixed in the descriptions only, in steps 18, 19 and 20
   (releases 1.1.2, 1.2.1, 1.3.1): `compare_designs` leads with the question it answers,
   and the two tools it lost to point that question to it. A new eval case (M21 in steps
   18 and 19, M22 in step 20) holds the fix in place; contract tests updated.
2. **Evals through Claude Code** (`scripts/claude-code.ts`, steps 17 to 21). The fork has
   no API credits, so the eval had only ever been a manual pass. `--runner=claude-code`
   runs the same cases through `claude -p` on the user's Claude plan. Step 21 got its own
   `scripts/evals.ts` for its 25 cases (they have no arguments, so it grades the tool name
   against `expect` and `also`).
3. **Fault checks** (`npm run check:faults`, steps 18 and 21). Each breaks one rule in
   `src/`, runs only the test file that should notice, expects it to fail, then restores
   the file byte for byte. 5 of 5 and 6 of 6 caught.
4. **Live RLS check** (`npm run check:live-rls`, step 21). Read-only catalog queries on
   the real Neon branch: the connector role's rights and forced RLS with tenant policies
   on every `org_id` table.
5. **Screenshots at the top of every NOTES** (steps 1 to 21): the main `claude.png` and
   `chatgpt.png` side by side, the rest linked.

## Decisions and why

- **Descriptions, not a new tool shape.** A patch release keeps every client's
  integration intact; the gate's fingerprint still forces a fresh eval, which is right.
- **Claude Code isolation.** The eval must measure the server's tools, not Claude Code's.
  So: `--strict-mcp-config` with only this server, `--tools ""` (no files, shell or web),
  `--setting-sources ""` and `--disable-slash-commands` (no personal settings, hooks or
  skills), a chat assistant's `--system-prompt`, and a temp working folder (no project
  CLAUDE.md). The bearer token goes in a temp MCP config file deleted in `finally`, never
  on the command line.
- **Choice runs approve nothing.** With no tool in `--allowedTools`, Claude Code refuses
  the call, so the first `mcp__stockroom__` call in the stream is graded and nothing runs.
  That makes the confirmation prompts safe. `--live` approves only tools whose
  `readOnlyHint` is true.
- **Staging uses a throwaway user**, as the release gate already does: tool choice depends
  on `tools/list` and the prompt, not on data, so no seeded eval user is needed there.
- **The gate stays honest.** After deploying 1.1.2 to staging, the manual-mode gate
  BLOCKED (fingerprint `36d8f960` vs recorded `6a46bb0c`). Production was not deployed
  past it.
- **CI keeps the manual record.** CI has no Claude login, so `--runner=claude-code` is a
  local path only; the docs say so.

## Tried and changed

- Fault F2 in step 21 first pointed at `test/security.test.ts` because of its name; every
  test passed. The staff refusal on purchase orders is in `test/inventory.test.ts`. The
  mapping was fixed and the run recorded in NOTES: a test file's name is not proof.
- The first port script used a bash heredoc; the shell safety check refused it. Port
  scripts are written with the Write tool and run with `node` instead.

## Verified

Tests: 359, 363, 396, 418, 203 (steps 17 to 21), typecheck clean in each. Staging
deployed for steps 18 (`000482e4`), 19 (`812de675`) and 20 (`65d5abea`); the live
cross-tenant checks passed on all three.

## Later the same day: the evals ran and production was released

The user signed in the `claude` command, so the gate could run.

- **Step 18:** first run 29 of 31, BLOCKED. M21 (row 6) passed; M12 and S08 chose the look
  (`get_report_status`, `view_draft`) that their own descriptions ask for. The runner was
  unfair to them: a new chat, a made-up report ID, no draft. Both cases now get real data
  on staging and may run that one read-only look (`looks_first`), and the next call is
  graded. Descriptions, baseline and expected tools were not touched, and the first run is
  kept in `evals/results/`. Then 31 of 31, and 1.1.2 went to production (`b64e6ee1`).
- **Steps 19 and 20:** 31 of 31 and 33 of 33, then production (`5e56f18d`, `861cd84a`). In
  step 20 a report spends plan units, so the preparation answers the cost confirmation.
- **Step 21:** 19 of 25, below the 80% baseline, recorded as it is. Three misses are
  follow-ups that mean nothing in a chat of their own; three are Claude looking at the stock
  before it writes. Nothing was tuned after seeing the number; the manual pass stays the
  release record.
- **Checked, not assumed:** a choice run really runs nothing. One read and one write tool
  were tried on staging, both calls were refused, and the server's own audit log was empty.
- **A runner bug:** the two-message chat found the end of the first answer with a pattern
  that depended on the order of JSON keys, so the second message was never sent and the run
  timed out. It parses each line now, and a timed-out run is an error, never graded on what
  it got so far.

## Later the same day: the live RLS check on production

The user allowed it; it passed (connector role has none of the four rights, 15 of 15 company
tables forced, one identical tenant policy each). Reading the script before recording the
result showed a hole: `bool_or` passed a table if any one policy named the tenant, while
Postgres joins permissive policies with OR, so a second `USING (true)` policy would have
opened the table unseen. Proved with a planted policy in a throwaway local database (old
version: PASSED), fixed with `bool_and`, and the policies are now printed word for word.
Four planted faults are caught. Production was then checked again with the fixed version.

## Later still: row 6 retaken in Claude

The user asked the row 6 prompt on production: `compare_designs`, first call, audit entry
147 (17:46:20 UTC), and the answer matches the flat sheet and `customers`. Step 18's NOTES
keeps the 2026-12-09 result (26 of 27) as it was and adds the retake beside it.

## Last check before the v4 tags: two free-plan limits

The user asked for one more look at every step before the push. Another session had just
fixed the KV write limit in steps 14 to 17 (their NOTES). All 21 steps passed typecheck and
tests, and all 21 Workers answered, but a 401 proves little: the KV fault had hidden behind
one. So the free-plan limits were checked too.

`pg_postmaster_start_time()` on every Neon branch showed the databases of steps 14 to 20
awake for 18 to 70 hours without a break, while the others slept. Cause: the event relay's
cron ran every minute and reads Neon for every company. At 0.25 CU that is 6 of the free
plan's 100 compute hours a day per database, and steps 17 to 20 have four in one project.

- **Chosen:** the relay every six hours, schedule only. The bootcamp asks for no
  frequency, and the queue already sends events at once; the relay only re-sends lost ones.
- **Result:** set live at 19:05 UTC and read back. At 19:18 every database had slept except the
  one of steps 18 and 19, which the user had been using until 19:13; no relay query after that.
- **Not chosen:** every hour (still about 1.5 compute hours a day in that project, with an
  unknown amount left), or a "something is pending" flag in KV so the relay could skip Neon
  (new code and a new race, the night before grading).
- **Left alone:** steps 7 to 13 have the same uncaught KV write as steps 14 to 17 had. They
  have no cron and are on another account, so a used-up limit is unlikely there.

## 2026-12-13: cloning the tag like a grader

The v4 tags were pushed (14 of 14 CI runs passed) when the user asked whether a grader
could really check every step without trouble. So the tag was cloned from GitHub into an
empty folder and steps 1 to 7 were installed and tested there. The tests passed; the
typecheck of steps 4 to 7 failed, and steps 8 to 21 had the same fault.

- **Why nobody saw it:** `wrangler types` takes the secrets' names from `.dev.vars`, which
  is git-ignored. This computer has the file, and CI copied the example to `.dev.vars`
  first, so both always passed.
- **Fix:** the typecheck reads `.dev.vars.example` (`--env-file`), and CI no longer copies
  the file, so CI now fails if a fresh clone would. Chosen over telling the grader to copy a
  file, because a check that needs a hidden step is the fault itself.
- **Also found:** steps 5 to 7 started plain Postgres under the same container name that
  step 8 needs with pgvector, so going through the steps in order broke at step 8. One
  image now. And nothing told a grader that a new account starts in an empty company, so
  `GRADING-INDEX.md` has "Signing in and running it yourself".
- **Then all 21 steps from a fresh clone:** 20 passed. Step 21 had one failure: Git on
  Windows checks files out with CRLF line ends, and its eval-sheet test compared a prompt of
  several lines that has LF. CI runs on Linux and this folder's copy has LF, so neither
  showed it. The test now ignores the line ends, and all 203 pass in that clone.
- **Pushed:** `step-21-done-v4` first; all 14 workflows passed on `3fb4d1a`, now without the
  copied `.dev.vars`. Then `step-01-done-v5` to `step-20-done-v5`, then `main`.
- **Lesson:** "passes here" and "passes in CI" were both true and both missed it. Test from
  a fresh clone of the pushed tag before calling it ready.

## Unfinished

- Step 21's eval should run each role's prompts in order in one chat, like the manual pass.

## Where the next session starts

1. When the video links arrive: the next tags (`-v6`, `step-21-done-v5`); never move a pushed tag.
