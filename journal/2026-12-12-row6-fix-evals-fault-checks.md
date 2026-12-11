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

## Unfinished

- The `claude` command on this computer is signed out (`claude auth login` was started in
  a terminal tab; the user has to finish it in the browser). Until then no Claude Code
  eval has run, so production for steps 18 to 20 still serves the old descriptions.
- `npm run check:live-rls` has not run: it reads the production database, and that needs
  the user's go-ahead.
- `REFLECTIONS-AND-CLIENT-DRAFT.md` appeared at the root during the session, written by
  another tool as a copy-paste draft of reflections. Not committed. Reflections must be
  the user's own words.

## Where the next session starts

1. If `claude auth status` shows logged in: `npm run release:gate -- --runner=claude-code`
   in step 18 (account 2 loaded); if it passes, `npm run deploy:production`, then the same
   for 19 (account 2) and 20 (account 3). Put the results in each NOTES.
2. Ask the user to retake row 6 in Claude on production; check the audit log.
3. If allowed, `npm run check:live-rls -- --production` in step 21; record it.
4. New tags only when the user asks (`-v4`; never move a pushed tag).
