# Changelog: Stockroom Inventory

Every release gets an entry here, with `RELEASE` in `src/release.ts` bumped to match
([RELEASE.md](RELEASE.md)). Versions follow semantic versioning as clients see it: a
**major** release removes or renames a tool, an argument or a field that saved prompts or
the widgets rely on (after one release in which old and new work side by side); a
**minor** release adds tools, fields or behaviour; a **patch** fixes behaviour without
changing any tool's shape.

Stockroom Inventory started from a copy of the step 20 server's plumbing, so its version
number continues that line (1.3.0) rather than restarting at 1.0.0: the release header
and the eval gate compare versions, and a restart would make an older build look newer.

## 1.3.1 (2026-12-11), fixes from a code review

**Released 2026-12-10, 21:30 UTC (2026-12-11 in Pakistan)** through the release path in
[RELEASE.md](RELEASE.md), by hand: architecture check, typecheck and 203 tests passed;
staging (Worker version `b9be7400`) passed the cross-tenant check 16 of 16 and the eval
gate (same `tools/list` fingerprint as the recorded pass); then production (Worker
version `0d3e64f6`), whose `/mcp` answers 401 without a token with
`X-Stockroom-Release: 1.3.1`. No D1 or Neon migration.

**CI on GitHub, same commit (`2d75eda`), green:** [run 48652830326](https://github.com/osamaminhas0/learn-mcp/actions/runs/48652830326)
(push to `main`) passed `test`, `deploy-staging`, `check-staging` and `release-gate`;
its `deploy-production` job waits for the environment's manual approval, which was not
needed because production already ran 1.3.1 from the release above. The redeploy put
staging on Worker version `ba87d5ca` (still 1.3.1). The tests also passed on the
`step-21-done` tag ([run 48652838786](https://github.com/osamaminhas0/learn-mcp/actions/runs/48652838786)).

**Redeployed by CI, 2026-12-11, same 1.3.1 code:** the next push to `main` (`208a1b7`,
docs only) ran the whole path again ([run 48728336201](https://github.com/osamaminhas0/learn-mcp/actions/runs/48728336201)):
staging became Worker version `dfc5fd63`, and the `deploy-production` job, approved at
08:01 UTC, put production on `88672d5e`. Both answer 401 without a token with
`X-Stockroom-Release: 1.3.1`.

A patch: no tool, argument, field or description changed, so `tools/list` (and the
eval gate's fingerprint) is the same as 1.3.0's. Each fix has a regression test.

- **Fixed:** an approved PO whose Workflow run had failed for good (its send step ran
  out of retries during an outage) or was stopped stayed `approved` forever, and
  approving it again said "it is on its way". `approve_purchase_order` now restarts such
  a run; the restarted run re-reads the PO and the approver's role before sending
  (`startPoRun` in `src/po-workflow.ts`; `test/po-workflow.test.ts`).
- **Fixed:** if the import queue could not be reached, `import_csv` left the import
  `running` forever with every row waiting, and told the model the database was down. It
  now closes the import with every row `failed` and a clear reason, and says nothing was
  imported (`src/imports.ts`, log event `import_send_failed`; `test/imports.test.ts`).
- **Fixed:** ordering exactly the same lines from the same supplier on the same day,
  after the first order had been delivered, returned the delivered order instead of
  creating a new one. Only a still-open order now counts as "the same order"
  (`src/purchase-orders.ts`; `test/inventory.test.ts`).
- **Docs:** this changelog, [RELEASE.md](RELEASE.md) (release checklist and rollback) and
  [OBSERVABILITY.md](OBSERVABILITY.md).

## 1.3.0 (2026-12-10), first release of Stockroom Inventory

The first release to shops. 22 tools, four widgets, one Workflow, one import queue.

- **Added:** stock (`show_stock`, `record_stock_movement`), reordering
  (`open_reorder_form`, `create_purchase_order`), purchase orders
  (`get_purchase_order`, `list_purchase_orders`, `approve_purchase_order`,
  `cancel_purchase_order`, `confirm_delivery`), suppliers (`list_suppliers`,
  `search_supplier_terms`, `add_supplier_document`), imports (`import_csv`,
  `get_import_status`), the dashboard (`show_inventory_dashboard`), and the company tools
  carried from the sales server (members, settings, audit log, `list_my_companies`).
- **Added:** widgets `ui://stockroom-inventory/v1/...`: stock table, reorder form, PO
  card and KPI dashboard.
- **Added:** the PO approval Workflow (cool-off, re-check the approver, send to the
  supplier outbox, wait for the delivery, reminders when late) and the CSV import queue
  with its dead-letter queue.
- **Fixed (same day, before any shop used it):** `confirm_delivery` accepted an order
  that was approved but not yet sent; it now refuses with "not sent to the supplier yet",
  and the stock is unchanged. The PO card coloured every step up to the current status,
  so a skipped "Sent" looked done; it now colours only the steps in the order's history
  (`widgets/po-card/steps.ts`). Four regression tests.
- **Changed (2026-12-10, after the first eval pass):** tool descriptions only, behind the
  eval misses (two of them came from our own text telling the model to call
  `list_suppliers` first). No tool, argument or field was added or removed; the change
  is listed in [evals/RESULTS.md](evals/RESULTS.md), and both clients ran the 25 prompts
  again before the gate passed.
