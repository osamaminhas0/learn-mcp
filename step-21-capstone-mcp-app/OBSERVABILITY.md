# Observability: where to look when something breaks (step 21: Stockroom Inventory)

The Worker `learn-mcp-step-21` (and `learn-mcp-step-21-staging`) sends every log line
and a trace of every request to Cloudflare: `observability` in `wrangler.jsonc` turns on
logs, invocation logs and traces, sampled at 100 percent, which is fine at a few shops'
traffic. Nothing else is needed: no agent and no third-party service. Everything below is
in the Cloudflare dashboard under **Workers & Pages → learn-mcp-step-21 → Observability**
(logs and traces) and **Metrics**.

## What is recorded

### One log line per tool call (`src/log.ts`)

```json
{ "event": "tool_call", "org": "<company id>", "user": "<user id>", "requestId": "<uuid>",
  "tool": "show_stock", "kind": "read", "outcome": "ok", "errorType": null, "ms": 143,
  "release": "1.3.1", "version": "<Worker version ID>" }
```

| Field | Meaning |
| --- | --- |
| `org`, `user` | Who called, from the verified token (never from tool input). Opaque IDs, not emails |
| `requestId` | The same ID goes into the import queue messages, the PO Workflow run and the audit log, so one search follows a purchase order or an import from the chat to the last row |
| `tool`, `kind` | The tool, and `read` or `write` (from its `readOnlyHint`; reads and writes have separate rate limits) |
| `outcome` | `ok`; `error` (a clear, recoverable error the model saw); `forbidden` (role or scope); `rate_limited`; `confirmation_asked` (a destructive tool waiting for the user); or `threw` (an unexpected exception) |
| `errorType` | `null` when ok; otherwise the class of failure (a Postgres SQLSTATE such as `sqlstate_40001`, or an error name), never a message |
| `ms` | How long the tool took |
| `release`, `version` | The release in `src/release.ts` and the Cloudflare Worker version that served the call. Every HTTP response carries the same in its `X-Stockroom-Release` header, so after a release or a rollback one filter compares versions ([RELEASE.md](RELEASE.md)) |

**Never logged:** tool arguments, product, supplier or note text, emails, tokens, and
error messages (a database error can quote a row). `test/observability.test.ts` checks
this on real tool calls, and rule R7 in [ARCHITECTURE.md](ARCHITECTURE.md) makes every
`console` call in `src/` a `JSON.stringify({...})` line, so every field is filterable.

### Background work and failures

| `event` | Written by | What it means |
| --- | --- | --- |
| `po_send` | `src/po-workflow.ts` | The approval Workflow sent a PO to the supplier outbox (after the cool-off and a fresh check of the approver's role) |
| `po_reminder` | `src/po-workflow.ts` | A delivery was late; reminder `n` was recorded in `po_reminders` |
| `po_run_end` | `src/po-workflow.ts` | The run finished: the order was received or cancelled, with the reminder count |
| `po_run_start_failed` | `src/server.ts` | `approve_purchase_order` recorded the approval but could not start the Workflow run |
| `import_batch` | `src/imports.ts` | A batch of CSV rows was processed, with its outcome; each row's own result (`done`, `failed` with a reason, or `refused`) is in `import_rows` |
| `import_batch_retry` | `src/imports.ts` | An unexpected error; the queue will retry the batch (bad data is never retried, it is marked `failed`) |
| `import_dead_letter` | `src/imports.ts` | A batch failed three times; its rows were marked `failed` so the import still finishes |
| `import_message_rejected`, `import_message_rejected_retry` | `src/imports.ts` | A message that didn't parse or failed its envelope check |
| `import_send_failed` | `src/imports.ts` | `import_csv` could not reach the queue; the import was closed with every row `failed`, and the caller was told nothing was imported |
| `embedding_failed` | `src/supplier-terms.ts` | Workers AI could not embed a supplier document or a question |
| `db_connection_error` | `src/db.ts` | Hyperdrive or Neon refused or dropped a connection |
| `audit_write_failed` | `src/audit.ts` | An audit row could not be written (the tool result is still returned) |
| `kv_cache_write_failed` | `src/cache.ts` | A settings cache write failed; it is best effort and never fails the call (the lesson of step 18's 1.1.1 incident) |
| `inventory_query_failed` | `src/server.ts` | A database call inside a tool failed unexpectedly; the model got "could not be reached just now, try again" and only the error code was logged |

### Traces (`src/trace.ts`)

Cloudflare traces every request and every binding call (D1, KV, Queues, Workflows,
Workers AI, fetch) by itself. The code adds named spans for what Cloudflare can't know:

- `mcp.tool` around each tool call, with `mcp.tool`, `mcp.kind` and `mcp.outcome` attributes;
- `neon.transaction` around each `forTenant` transaction, and `neon.connect` around
  getting a connection through Hyperdrive.

So one slow call reads as a tree: `mcp.tool show_inventory_dashboard > neon.transaction
> neon.connect`, and you can see whether the time went to the connection, the query, or
the tool's own code. Span attributes follow the log rule: IDs, names, counts and
outcomes only.

## Where to look

| Symptom | Look here |
| --- | --- |
| A shop says "it gave an error" | Logs: `event = "tool_call"`, `org = <their company id>`, `outcome != "ok"`; the `errorType` says which class of failure, the `requestId` finds the rest of the story |
| One tool is slow | Logs: `ms` for that `tool`; Traces: its `mcp.tool` spans and the `neon.*` children |
| An approved PO never shows "sent" | Dashboard **Workflows → learn-mcp-step-21-po-approval**: the run's steps and where it is waiting; logs `po_send`, `po_run_start_failed`. The Workflow sends only after the cool-off (`PO_SEND_DELAY`) and only if the approver is still a manager |
| A delivery reminder didn't arrive | The same run: is it in `wait for delivery n`? Logs `po_reminder`; table `po_reminders` |
| An import is stuck on "running" | Dashboard **Queues → learn-mcp-step-21-imports** and its DLQ; logs `import_batch_retry`, `import_dead_letter`; `get_import_status` shows each failed row's reason |
| Supplier-terms search says "couldn't find it" too often | Logs `embedding_failed`; then the retrieval eval (`npm run eval:retrieval`) against the threshold 0.55 |
| Many 401s | Requests to `/mcp` and `/api/auth/*`; usually an expired or wrong-audience token (a staging token on production is refused on purpose) |
| Suspected cross-company access | Logs: `outcome = "forbidden"` by `org`; the audit log (`list_audit_log`, per company); then `npm run check:staging` |

## From a laptop

```bash
npx wrangler tail learn-mcp-step-21 --format json                  # live logs, production
npx wrangler tail learn-mcp-step-21 --env staging --format json    # live logs, staging
npx wrangler deployments list                                       # which version is live
```

`wrangler tail` shows the same JSON lines as the dashboard, as they happen. Filter them
with `--search` (for example `--search po_send`) or by piping through `jq`.
