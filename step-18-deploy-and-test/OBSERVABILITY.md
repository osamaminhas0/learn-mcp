# Observability: where to look when something breaks (step 17, updated for step 18)

The Worker `learn-mcp-step-18` sends every log line and a trace of every request to
Cloudflare (`observability` in `wrangler.jsonc`: logs on, invocation logs on,
traces on, sampling 100 percent, which is fine at this traffic). Nothing else is
needed: no agent, no third-party service. Everything below is in the Cloudflare
dashboard under **Workers & Pages → learn-mcp-step-18 → Observability** (logs and
traces) and **Metrics**.

## What is recorded

### One log line per tool call (`src/log.ts`)

```json
{ "event": "tool_call", "org": "<company id>", "user": "<user id>", "requestId": "<uuid>",
  "tier": "shared", "tool": "list_orders", "kind": "read", "outcome": "ok",
  "errorType": null, "ms": 182, "release": "1.1.0", "version": "<Worker version ID>" }
```

| Field | Meaning |
| --- | --- |
| `org`, `user`, `tier` | Who called, from the verified token (never from tool input) |
| `requestId` | The same ID travels into queue messages, Workflow runs, events and the audit log, so one search finds the whole story |
| `tool`, `kind` | The tool, and `read` or `write` (from its `readOnlyHint`) |
| `outcome` | `ok`; `error` (a clear tool error the model saw); `forbidden` (role or scope); `rate_limited`; `confirmation_asked` (a destructive tool waiting for the user); or `threw` (an unexpected exception) |
| `errorType` | `null` when ok; otherwise the class of failure, for example `sqlstate_40001` for a Postgres error code or `TypeError` |
| `ms` | Time the tool took |
| `release`, `version` | Step 18: the release (`src/release.ts`) and the Cloudflare Worker version that served the call, so after a release or a rollback you can compare versions with one filter. Every HTTP response carries the same in its `X-Stockroom-Release` header |

**Never logged:** tool arguments, emails, names, product or customer text, tokens
or connection strings. `test/observability.test.ts` and `test/security.test.ts`
fail if one appears, and architecture rule R7 keeps every log line JSON.

Other events, all JSON: `import_batch`, `import_batch_retry`, `import_dead_letter`
(Queues), `report_confirmation_check`, `report_publish_check` (Workflow),
`events_published`, `events_publish_retry`, `events_dead_letter`, `event_relay`
(Events), `sales_query_failed`, `db_connection_error`, `audit_write_failed`,
`embedding_failed`.

### Spans in each trace (`src/trace.ts`)

Workers traces the request, the `fetch` calls and the bindings by itself. The
server adds custom spans so one tool call can be followed into each service:

| Span | Around | Attributes |
| --- | --- | --- |
| `mcp.tool <name>` | the whole tool call | `mcp.tool`, `mcp.kind`, `mcp.outcome`, `tenant.tier`, `request.id` |
| `neon.transaction` | one tenant transaction (`forTenant`) | `db.system`, `tenant.tier`, `db.read_only` |
| `neon.connect` | opening the connection through Hyperdrive | `db.system`, `tenant.tier` |
| `queue.send` | sending to `ORDER_IMPORTS` or `EVENTS` | `queue.binding`, `queue.messages` |
| `workflow.create` | starting a `SALES_REPORT` run | `workflow.binding` |
| `workflow.sendEvent` | sending the approval to a waiting run | `workflow.binding`, `workflow.event` |

A failing span gets status error and the same `errorType` name as the log line.

## When something breaks

| Symptom | Look here first |
| --- | --- |
| "The assistant said it couldn't do X" | Logs: filter `event = tool_call` and `outcome != ok` for the time; `errorType` says which class. `forbidden` is a role or scope, `rate_limited` the limit of 20 writes or 120 reads per user per minute |
| A tool is slow | Traces: open a slow `mcp.tool` span. A long `neon.connect` means the connection (Hyperdrive or Neon waking up); a long `neon.transaction` with a short connect means the query |
| An import never finished | Logs: `import_batch_retry` and `import_dead_letter` with the `importId`; then `get_import_status`. Rows are `failed` (bad data) or `refused` (the user lost the right) |
| A report is stuck | Dashboard **Workflows → learn-mcp-step-18-sales-report**: the run's steps and where it is waiting; logs `report_publish_check` |
| An event never arrived | Logs: `events_publish_deferred`, `events_publish_retry`, `events_dead_letter`; the outbox in Neon keeps it until it is delivered |
| A client reports one bad call | Ask for the time and the tool; find its `requestId` in the logs, then search that `requestId` to see the queue, Workflow and audit rows of the same request |
| Errors went up after a deploy | **Metrics**: requests, errors and CPU time per version; roll back with `wrangler rollback` if the new version is the cause |
| The model picks the wrong tool | Not a log problem: run `npm run evals` and compare with `evals/results/` |

## Running the logs from a terminal

```bash
npx wrangler tail learn-mcp-step-18 --format json
```

Load the account first (steps 14 and later live on the second Cloudflare account).
