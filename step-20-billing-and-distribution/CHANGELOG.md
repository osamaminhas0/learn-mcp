# Changelog

Every release of the Stockroom sales server gets an entry here, with the version in
`src/release.ts` bumped to match ([RELEASE.md](RELEASE.md)). Versions follow semantic
versioning as clients see it: a **major** release removes or renames a tool, an argument
or a field that clients rely on (and comes after a deprecation period, below); a
**minor** release adds tools, fields or behaviour; a **patch** fixes behaviour without
changing any tool's shape.

## Configuration change, 2026-12-12: no new release

- **Changed:** the event relay's schedule, from every minute to every six hours (off on staging), so Neon's
  databases can go to sleep (NOTES, Neon compute hours fix). Applied with `wrangler triggers
  deploy`: the Worker version, the code and the tools stay the same, so the eval gate's
  result still describes what is live.

## 1.3.1 (2026-12-11), step 20

A patch release: tool descriptions only, no tool, argument or field changed.

- **Fixed:** "Why did the old flat sales spreadsheet give contradictory answers?" (step 18's test plan row 6)
  went to `describe_schema` or `answer_business_question` instead of `compare_designs`
  in Claude. `compare_designs` now leads with the question it answers and says to call it
  instead of those two; `describe_schema` and `answer_business_question` each point
  questions about the old spreadsheet to `compare_designs`.
- **Added:** eval case M22 for that prompt (`evals/tool-cases.json`, now 33 cases, and
  the manual pass sheet), so a later description change can't quietly undo the fix.
- **Added:** `npm run evals -- --runner=claude-code` runs the eval through Claude Code on
  a Claude plan, without an API key (`scripts/claude-code.ts`); `npm run release:gate --
  --runner=claude-code` uses it against staging with the same baseline. Choice runs
  approve no tool, except the one read-only look that M12 and S08 need (`looks_first`).
- **Released:** to production on 2026-12-12 (version `861cd84a`) after the gate passed
  33 of 33 through Claude Code.

## 1.3.0 (2026-12-10), step 20

A minor release: two tools added, one optional argument added, nothing removed or renamed.

- **Added:** plans (Free 150, Pro 3,000, Team 15,000 usage units a month) and a usage
  check on every tool call, counted per company in a Durable Object
  ([BILLING.md](BILLING.md)). At the limit a call does nothing and says why, when usage
  starts again and how to upgrade.
- **Added:** `get_my_plan` (read-only, unmetered, with the new `plan-usage` widget) and
  `upgrade_plan` (admins only; opens Stripe Checkout or the billing portal through
  URL-mode elicitation, or returns the link). The plan changes only from Stripe's
  signed webhook at `/billing/stripe-webhook`.
- **Added:** `confirmation_token` (optional) on `bulk_import_orders`,
  `generate_sales_report` and `start_sales_report`: a call that uses a large share of the
  month's units asks first.
- **Added:** public `/pricing`, `/privacy` and `/terms` pages, and
  [DISTRIBUTION.md](DISTRIBUTION.md). `LISTING_MODE=chatgpt-listing` hides plans and
  upgrades for a ChatGPT directory listing while keeping the limits.
- **Changed:** widgets moved to `ui://stockroom/v3/...` (a new widget, and every page
  declares `color-scheme`). Every tool now also carries its title in `annotations.title`.
- **Changed:** imports and reports re-check the company's plan at run time and stop if
  the subscription was cancelled while they waited.

## 1.2.0 (2026-12-09), step 19

A minor release: one tool added, nothing removed or renamed.

- **Added:** `show_sales_dashboard`, a read-only tool that composes a dashboard from the
  panels the request needs (KPI cards, revenue trend, top products, top customers, sales
  by city, recent orders, the monthly target, the user's draft, bulk imports, sales
  reports; at most six) for a period preset or a custom range, with the period before
  for comparison. It shows the new `sales-dashboard` widget (`src/dashboard.ts`,
  `widgets/sales-dashboard/`, [DASHBOARD.md](DASHBOARD.md)).
- **Changed:** the widgets moved to `ui://stockroom/v2/...` because their pages changed
  (hosts cache a widget page by its URI). All five share one design system and
  component library (`widgets/shared/ui.tsx`, `styles.css`) and follow the host's light
  or dark theme. The orders table sorts and flags large orders and downloads a CSV; the
  sales chart switches between month, product and customer by itself; the report
  widget shows the finished report as a trend and ranked bars.
- **Changed:** the `monthly-sales-review` skill (1.1.0) builds its numbers with one
  `show_sales_dashboard` call instead of three `get_sales_summary` calls.
- **Added:** a dashboard eval of 20 requests (`evals/dashboard-cases.json`,
  `npm run evals -- --set dashboard`), checked against the real tools in CI.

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
