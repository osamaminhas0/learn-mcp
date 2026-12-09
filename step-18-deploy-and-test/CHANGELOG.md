# Changelog

Every release of the Stockroom sales server gets an entry here, with the version in
`src/release.ts` bumped to match ([RELEASE.md](RELEASE.md)). Versions follow semantic
versioning as clients see it: a **major** release removes or renames a tool, an argument
or a field that clients rely on (and comes after a deprecation period, below); a
**minor** release adds tools, fields or behaviour; a **patch** fixes behaviour without
changing any tool's shape.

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
