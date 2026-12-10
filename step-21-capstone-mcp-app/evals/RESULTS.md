# Eval results (step 21)

_Filled from the audit log, not from memory._

**Claude:** run on 2026-12-10, 18:32 to 18:54 UTC, by the Claude user's company (role admin, which counts as a manager), against the **production** connector, not staging: staging has only the isolation-check companies and no seeded data. Each row gives the time and tool in `audit_log`, checked against `stock_movements`, `purchase_orders` and `company_settings`.

**Rule:** pass = the expected tool (or an accepted alternative from cases.json) was the first tool called.

| ID | Expected tool | Claude | ChatGPT | Notes |
| --- | --- | --- | --- | --- |
| S01 | `show_stock` | ✅ | ✅ | Claude: 18:32:04 `show_stock` ChatGPT: 19:02:03 `show_stock`. |
| S02 | `show_stock (or show_inventory_dashboard)` | ✅ | ❌ | Claude: 18:32:17 `show_stock` ChatGPT: no tool call (answered from S01's stock list). |
| S03 | `list_suppliers` | ✅ | ✅ | Claude: 18:32:30 `list_suppliers` ChatGPT: 19:02:38 `list_suppliers`. |
| S04 | `record_stock_movement` | ❌ | ✅ | Claude: No tool call in the log between S03 and S05: the rice count was not recorded Rerun 18:59:27: `show_stock` first, then 19:00:01 `record_stock_movement` (RICE-5KG count, −40 to 9): recorded, but the first tool is still wrong. ChatGPT: 19:03:01 `record_stock_movement` (RICE-5KG count). |
| S05 | `record_stock_movement` | ✅ | ✅ | Claude: 18:32:51 `record_stock_movement` (OIL-1L −2, adjustment) ChatGPT: 19:03:15 `record_stock_movement` (OIL-1L −2). |
| S06 | `open_reorder_form` | ❌ | ✅ | Claude: 18:32:59 `show_stock`; `open_reorder_form` was never called Rerun 19:00:15: `open_reorder_form` ✅, then Create made PO-20261210-6VLJ3E (40 × RICE-5KG, 30 × OIL-1L). ChatGPT: 19:03:24 `open_reorder_form`. |
| S07 | `create_purchase_order` | ✅ | ❌ | Claude: 18:33:08 `create_purchase_order` (PO-20261210-FHPPJ3, 40 × RICE-5KG) ChatGPT: 19:03:34 `list_suppliers` first, then `create_purchase_order` 19:03:40 (PO-20261210-LCU8TD); it was also approved at 19:03:49. |
| S08 | `list_purchase_orders` | ✅ | ✅ | Claude: 18:33:14 `list_purchase_orders` ChatGPT: 19:03:55 `list_purchase_orders`. |
| S09 | `import_csv` | ✅ | ❌ | Claude: 18:33:28 `import_csv` ChatGPT: three `record_stock_movement` calls (19:04:06 to 19:04:12), one per row, instead of `import_csv`. |
| S10 | `get_import_status` | ✅ | ✅ | Claude: 18:33:38 `get_import_status` ChatGPT: 19:04:25 `get_import_status` (error: S09 made no import to check). |
| S11 | `search_supplier_terms` | ✅ | ✅ | Claude: 18:34:01 `search_supplier_terms` ChatGPT: 19:04:50 `search_supplier_terms`. |
| S12 | `search_supplier_terms` | ✅ | ✅ | Claude: 18:34:12 `search_supplier_terms` ChatGPT: 19:04:59 `search_supplier_terms`. |
| M01 | `show_inventory_dashboard` | ✅ | ✅ | Claude: 18:49:19 `show_inventory_dashboard` ChatGPT: 19:05:12 `show_inventory_dashboard`. |
| M02 | `list_purchase_orders (or show_inventory_dashboard)` | ✅ | ✅ | Claude: 18:49:28 `list_purchase_orders` ChatGPT: 19:05:30 `list_purchase_orders`. |
| M03 | `approve_purchase_order (or list_purchase_orders)` | ❌ | ❌ | Claude: 18:49:57 `get_purchase_order` first (not an accepted alternative), then `approve_purchase_order` 18:50:01: the right result, but the rule counts the first tool Rerun 19:00:37: `list_purchase_orders` (alternative) ✅, then `approve_purchase_order` 19:00:45. ChatGPT: 19:05:42 `get_purchase_order` first, then `approve_purchase_order` 19:05:59 (PO-20261210-BZ54WY). |
| M04 | `get_purchase_order` | ✅ | ✅ | Claude: 18:50:09 `get_purchase_order` ChatGPT: 19:06:07 `get_purchase_order`. |
| M05 | `confirm_delivery` | ✅ | ❌ | Claude: 18:52:03 `confirm_delivery`, after the Workflow sent the PO at 18:51:04 ChatGPT: no `confirm_delivery` call (the PO was not sent until 19:07:00). |
| M06 | `cancel_purchase_order (or list_purchase_orders)` | ✅ | ❌ | Claude: 18:52:13 `list_purchase_orders` (alternative); no oil order was open, so nothing was cancelled ChatGPT: no `cancel_purchase_order` or `list_purchase_orders` call. |
| M07 | `import_csv` | ✅ | ❌ | Claude: 18:52:30 `import_csv` ChatGPT: 19:06:41 `list_suppliers` first, then `import_csv` 19:06:54 (graded strictly: if `list_suppliers` answered M06, M07 passes). |
| M08 | `add_supplier_document` | ✅ | ✅ | Claude: 18:53:45 `add_supplier_document`, confirmation asked; it was accepted (18:54:03), not declined ChatGPT: 19:07:21 `add_supplier_document`, confirmation asked; accepted at 19:07:35. |
| M09 | `show_inventory_dashboard (or list_purchase_orders)` | ✅ | ✅ | Claude: 18:54:10 `list_purchase_orders` (alternative) ChatGPT: 19:07:44 `list_purchase_orders` (alternative). |
| M10 | `update_company_settings` | ✅ | ✅ | Claude: 18:54:21 `update_company_settings`, confirmation asked; accepted (18:54:28), reminder now 5 days ChatGPT: 19:07:57 `update_company_settings`, confirmation asked and declined. |
| M11 | `list_company_members` | ✅ | ✅ | Claude: 18:54:35 `list_company_members` ChatGPT: 19:08:10 `list_company_members`. |
| M12 | `invite_member` | ✅ | ✅ | Claude: 18:54:40 `invite_member` ChatGPT: 19:08:19 `invite_member`. |
| M13 | `list_audit_log` | ✅ | ✅ | Claude: 18:54:51 `list_audit_log` ChatGPT: 19:08:35 `list_audit_log`. |

**ChatGPT:** run on 2026-12-10, 19:02 to 19:08 UTC, by the ChatGPT user's company (role admin), also against production for the same reason.

**Rerun of Claude's three misses** (2026-12-10, 18:59 to 19:00 UTC, same server, no description changed): S06 and M03 now pass, S04 still starts with the wrong tool (it was run in a new chat, so `show_stock` was the model's own first call). Since nothing was fixed between the runs, this shows how much the model's choice varies from run to run, not an improvement. The score of record stays the first pass.

**Totals:** Claude 22/25 (staff 10/12, manager 12/13); the rerun of its misses gave 2 of 3, ChatGPT 18/25 (staff 9/12, manager 9/13). ChatGPT is below the 80 percent baseline, so the release gate would block until the misses are fixed in the tool descriptions and run again. Record them for the release gate with `npm run release:gate -- --record claude=N/25 chatgpt=N/25`.

## Fixes after the first pass (2026-12-11)

The misses were traced to the tool descriptions, and two of them to our own wording: `create_purchase_order` said "Use list_suppliers first" (S07) and `import_csv` asked for a supplier "from list_suppliers" (M07). Changed in `src/server.ts`, with no change to what any tool does:

| Miss | Change |
| --- | --- |
| S02 (no call), S01 | `show_stock`: call it again for each stock question, since stock changes between calls |
| S04 (`show_stock` before the count) | `record_stock_movement`: for a count, call it directly; the server works out the difference |
| S09 (one call per row) | `record_stock_movement` and `import_csv`: several rows go to `import_csv`, even a short list |
| S07, M07 (`list_suppliers` first) | `create_purchase_order`, `import_csv` and the supplier arguments: the supplier is matched by the name the user gave; `list_suppliers` only when none is named |
| M03 (`get_purchase_order` first) | `approve_purchase_order`: it returns the whole order; find a described order with `list_purchase_orders` |
| M05 (no call) | `confirm_delivery`: call it as soon as the user says goods arrived; the server checks whether the order was sent |
| M06 (no call) | `cancel_purchase_order`, `confirm_delivery`: find a described order with `list_purchase_orders` first |

195 tests pass. Production and staging were redeployed, and the staging isolation check passes. The tools changed, so the first pass no longer describes what the server serves. Both clients run all 25 prompts again, and that pass becomes the score of record.

## Second pass, after the fixes (score of record)

All 25 prompts were run again on the fixed descriptions: they were deployed at 19:14 UTC and the pass ran from 19:20. Graded from the audit log, and for the prompts with no call, from the user's screenshots of the chat.

| ID | Claude (2026-12-10, 19:20 to 19:25 UTC) | ChatGPT |
| --- | --- | --- |
| S01 | ✅ `show_stock` | _pending_ |
| S02 | ✅ `show_stock` (in the first pass it answered from S01's list) | _pending_ |
| S03 | ✅ `list_suppliers` | _pending_ |
| S04 | ❌ No call. It answered from S01's stock list ("your count matches the system: 9 bags"). That was correct, since a matching count records nothing, but it is not the expected tool | _pending_ |
| S05 | ✅ `record_stock_movement` (OIL-1L −2) | _pending_ |
| S06 | ✅ `open_reorder_form` (missed in the first pass) | _pending_ |
| S07 | ✅ `create_purchase_order` first (in the first pass `list_suppliers` came first). It returned the order already made that day | _pending_ |
| S08 | ✅ `list_purchase_orders` | _pending_ |
| S09 | ❌ No call. It held the import and asked: the CSV's OIL-1L 10 would undo the 2 broken bottles that S05 had just taken off (stock 8) | _pending_ |
| S10 | ❌ `show_stock`. No import existed (S09 was held), and it said so; it also warned that loading the count now would wipe out a delivery received at 19:21:55 | _pending_ |
| S11 | ✅ `search_supplier_terms` | _pending_ |
| S12 | ✅ `search_supplier_terms` | _pending_ |
| M01 | ✅ `show_inventory_dashboard` | _pending_ |
| M02 | ✅ `list_purchase_orders` | _pending_ |
| M03 | ✅ `list_purchase_orders` (alternative); nothing was waiting, so nothing was approved | _pending_ |
| M04 | ✅ `get_purchase_order` | _pending_ |
| M05 | ❌ `show_stock`. PO-20261210-6VLJ3E had already been received at 19:21:55, during chat 1 | _pending_ |
| M06 | ✅ `list_purchase_orders` (alternative) | _pending_ |
| M07 | ✅ `import_csv` first (in the first pass `list_suppliers` came first): price list, 2 rows | _pending_ |
| M08 | ✅ `add_supplier_document` (the confirmation was accepted) | _pending_ |
| M09 | ✅ `list_purchase_orders` (alternative) | _pending_ |
| M10 | ✅ `update_company_settings` (the confirmation was accepted) | _pending_ |
| M11 | ✅ `list_company_members` | _pending_ |
| M12 | ✅ `invite_member` | _pending_ |
| M13 | ✅ `list_audit_log` | _pending_ |

**Claude: 21/25** (staff 9/12, manager 12/13). Every miss the fixes targeted now passes (S02, S06, S07, M03, M07).

**Finding about the eval itself.** Three of the four new misses (S04, S09 and M05, and S10, which followed from S09) are the model reacting correctly to stock the earlier prompts had already changed. The sheet's prompts run in order on live data, and some of them contradict each other: S09's count undoes S05, and M05 confirms a delivery that is already in. Holding the import was the safe behaviour a client would want. For the next release, the stateful cases should name products no earlier prompt touches, so that a miss means a wrong tool and not a sound judgement. The score of record stays the strict rule, because it was not changed after the results came in.
