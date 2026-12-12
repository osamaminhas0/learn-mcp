# Changelog

Every release of the Stockroom sales server gets an entry here, with the version in
`src/release.ts` bumped to match ([RELEASE.md](RELEASE.md)). Versions follow semantic
versioning as clients see it: a **major** release removes or renames a tool, an argument
or a field that clients rely on (and comes after a deprecation period, below); a
**minor** release adds tools, fields or behaviour; a **patch** fixes behaviour without
changing any tool's shape.

## Configuration change, 2026-12-12: no new release

- **Changed:** the event relay's schedule, from every minute to every six hours, so Neon's
  databases can go to sleep (NOTES, Neon compute hours fix). Applied with `wrangler triggers
  deploy`: the Worker version, the code and the tools stay the same, so the eval gate's
  result still describes what is live.

## 1.1.2 (2026-12-11), step 18

A patch release: tool descriptions only, no tool, argument or field changed.

- **Fixed:** "Why did the old flat sales spreadsheet give contradictory answers?" (test plan row 6)
  went to `describe_schema` or `answer_business_question` instead of `compare_designs`
  in Claude. `compare_designs` now leads with the question it answers and says to call it
  instead of those two; `describe_schema` and `answer_business_question` each point
  questions about the old spreadsheet to `compare_designs`.
- **Added:** eval case M21 for that prompt (`evals/tool-cases.json`, now 31 cases, and
  the manual pass sheet), so a later description change can't quietly undo the fix.
- **Added:** `npm run evals -- --runner=claude-code` runs the eval through Claude Code on
  a Claude plan, without an API key (`scripts/claude-code.ts`); `npm run release:gate --
  --runner=claude-code` uses it against staging with the same baseline. Choice runs
  approve no tool, except the one read-only look that M12 and S08 need (`looks_first`).
- **Released:** to production on 2026-12-11 (version `b64e6ee1`) after the gate passed
  31 of 31; its first run was blocked at 29 of 31 (see NOTES, release 1.1.2).

## 1.1.1 (2026-12-09), step 18

- **Fixed:** the Workers KV cache (a company's placement and settings) is now best
  effort. On production the free plan's daily limit of KV writes ran out, the cache
  write threw, and every tool call failed with a 500 ("Bad Gateway" in Claude) although
  the answer had already been read from the database. A failed cache write is now
  logged (`kv_cache_write_failed`, with the cache name, never the key) and the request
  goes on (`src/cache.ts`, `test/cache.test.ts`).
- **Changed:** the placement cache lasts five minutes instead of one, so a busy company
  makes a fifth of the KV writes. A tier move still deletes the key at once.
- **Unchanged:** every tool, argument, description and widget.

## 1.1.0 (2026-12-09), step 18

Released to production with a 10 percent canary, then 100 percent; a practice rollback
to the previous version and a roll forward followed (see `NOTES.md`).

- **Added:** every response carries `X-Stockroom-Release: <release>; version=<Worker
  version ID>`, and every `tool_call` log line has `release` and `version` fields, so a
  log search or one request shows which build served it, before and after a rollback.
- **Added:** the server info names the release (`learn-mcp-step-18`, `1.1.0`).
- **Unchanged:** every tool, argument, description, widget and skill is the same as in
  1.0.0, so no client prompt or saved workflow needs to change, and the recorded eval
  pass still applies (the release gate checked the `tools/list` fingerprint).

## 1.0.0 (step 17)

The server as built in steps 1 to 17: 32 tools, 4 widgets, skills, background imports,
report Workflows with MCP Tasks, events, confirmations and audit, observability.

## Deprecation policy

A field or tool that clients use is never renamed or removed in one step. It is kept
working beside its replacement for at least one minor release, marked deprecated in its
description and in this file, and removed only in the next major release.
