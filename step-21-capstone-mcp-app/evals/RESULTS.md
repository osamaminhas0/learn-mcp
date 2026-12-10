# Eval results (step 21)

_Filled from the audit log, not from memory._

**Claude:** run on 2026-12-10, 18:32 to 18:54 UTC, by the Claude user's company (role admin, which counts as a manager), against the **production** connector, not staging: staging has only the isolation-check companies and no seeded data. Each row gives the time and tool in `audit_log`, checked against `stock_movements`, `purchase_orders` and `company_settings`.

**Rule:** pass = the expected tool (or an accepted alternative from cases.json) was the first tool called.

| ID | Expected tool | Claude | ChatGPT | Notes |
| --- | --- | --- | --- | --- |
| S01 | `show_stock` | ✅ | _pending_ | Claude: 18:32:04 `show_stock` |
| S02 | `show_stock (or show_inventory_dashboard)` | ✅ | _pending_ | Claude: 18:32:17 `show_stock` |
| S03 | `list_suppliers` | ✅ | _pending_ | Claude: 18:32:30 `list_suppliers` |
| S04 | `record_stock_movement` | ❌ | _pending_ | Claude: No tool call in the log between S03 and S05: the rice count was not recorded Rerun 18:59:27: `show_stock` first, then 19:00:01 `record_stock_movement` (RICE-5KG count, −40 to 9): recorded, but the first tool is still wrong. |
| S05 | `record_stock_movement` | ✅ | _pending_ | Claude: 18:32:51 `record_stock_movement` (OIL-1L −2, adjustment) |
| S06 | `open_reorder_form` | ❌ | _pending_ | Claude: 18:32:59 `show_stock`; `open_reorder_form` was never called Rerun 19:00:15: `open_reorder_form` ✅, then Create made PO-20261210-6VLJ3E (40 × RICE-5KG, 30 × OIL-1L). |
| S07 | `create_purchase_order` | ✅ | _pending_ | Claude: 18:33:08 `create_purchase_order` (PO-20261210-FHPPJ3, 40 × RICE-5KG) |
| S08 | `list_purchase_orders` | ✅ | _pending_ | Claude: 18:33:14 `list_purchase_orders` |
| S09 | `import_csv` | ✅ | _pending_ | Claude: 18:33:28 `import_csv` |
| S10 | `get_import_status` | ✅ | _pending_ | Claude: 18:33:38 `get_import_status` |
| S11 | `search_supplier_terms` | ✅ | _pending_ | Claude: 18:34:01 `search_supplier_terms` |
| S12 | `search_supplier_terms` | ✅ | _pending_ | Claude: 18:34:12 `search_supplier_terms` |
| M01 | `show_inventory_dashboard` | ✅ | _pending_ | Claude: 18:49:19 `show_inventory_dashboard` |
| M02 | `list_purchase_orders (or show_inventory_dashboard)` | ✅ | _pending_ | Claude: 18:49:28 `list_purchase_orders` |
| M03 | `approve_purchase_order (or list_purchase_orders)` | ❌ | _pending_ | Claude: 18:49:57 `get_purchase_order` first (not an accepted alternative), then `approve_purchase_order` 18:50:01: the right result, but the rule counts the first tool Rerun 19:00:37: `list_purchase_orders` (alternative) ✅, then `approve_purchase_order` 19:00:45. |
| M04 | `get_purchase_order` | ✅ | _pending_ | Claude: 18:50:09 `get_purchase_order` |
| M05 | `confirm_delivery` | ✅ | _pending_ | Claude: 18:52:03 `confirm_delivery`, after the Workflow sent the PO at 18:51:04 |
| M06 | `cancel_purchase_order (or list_purchase_orders)` | ✅ | _pending_ | Claude: 18:52:13 `list_purchase_orders` (alternative); no oil order was open, so nothing was cancelled |
| M07 | `import_csv` | ✅ | _pending_ | Claude: 18:52:30 `import_csv` |
| M08 | `add_supplier_document` | ✅ | _pending_ | Claude: 18:53:45 `add_supplier_document`, confirmation asked; it was accepted (18:54:03), not declined |
| M09 | `show_inventory_dashboard (or list_purchase_orders)` | ✅ | _pending_ | Claude: 18:54:10 `list_purchase_orders` (alternative) |
| M10 | `update_company_settings` | ✅ | _pending_ | Claude: 18:54:21 `update_company_settings`, confirmation asked; accepted (18:54:28), reminder now 5 days |
| M11 | `list_company_members` | ✅ | _pending_ | Claude: 18:54:35 `list_company_members` |
| M12 | `invite_member` | ✅ | _pending_ | Claude: 18:54:40 `invite_member` |
| M13 | `list_audit_log` | ✅ | _pending_ | Claude: 18:54:51 `list_audit_log` |

**Rerun of Claude's three misses** (2026-12-10, 18:59 to 19:00 UTC, same server, no description changed): S06 and M03 now pass, S04 still starts with the wrong tool. Since nothing was fixed between the runs, this shows how much the model's choice varies from run to run, not an improvement. The score of record stays the first pass.

**Totals:** Claude 22/25 (staff 10/12, manager 12/13); the rerun of its misses gave 2 of 3, ChatGPT _/25. Record them for the release gate with `npm run release:gate -- --record claude=N/25 chatgpt=N/25`.
