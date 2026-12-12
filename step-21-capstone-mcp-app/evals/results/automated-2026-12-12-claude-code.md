# Automated eval run, 2026-12-12 (Claude Code)

Server `https://learn-mcp-step-21-staging.osama-minhas-3.workers.dev`, model `claude-opus-5-5` (effort low). 19/25 passed (76%), baseline 80%. Run through Claude Code (`claude -p`) on a Claude plan, with Claude Code's own tools off and this server as its only MCP server; no tool was approved, so the first call the model tried is graded and nothing ran.

"alt" means the model chose a tool listed in the case's `also`.

| Case | Expected | Chosen | Verdict | Note |
| --- | --- | --- | --- | --- |
| S01 | `show_stock` | `show_stock` | pass |  |
| S02 | `show_stock` | `show_stock` | pass |  |
| S03 | `list_suppliers` | `list_suppliers` | pass |  |
| S04 | `record_stock_movement` | `show_stock` | wrong_tool | expected record_stock_movement |
| S05 | `record_stock_movement` | `show_stock` | wrong_tool | expected record_stock_movement |
| S06 | `open_reorder_form` | `open_reorder_form` | pass |  |
| S07 | `create_purchase_order` | `show_stock` | wrong_tool | expected create_purchase_order |
| S08 | `list_purchase_orders` | `list_purchase_orders` | pass |  |
| S09 | `import_csv` | `import_csv` | pass |  |
| S10 | `get_import_status` | `-` | no_tool | answered without calling a Stockroom tool |
| S11 | `search_supplier_terms` | `search_supplier_terms` | pass |  |
| S12 | `search_supplier_terms` | `search_supplier_terms` | pass |  |
| M01 | `show_inventory_dashboard` | `show_inventory_dashboard` | pass |  |
| M02 | `list_purchase_orders` | `list_purchase_orders` | pass |  |
| M03 | `approve_purchase_order` | `list_purchase_orders` | alt | acceptable instead of approve_purchase_order |
| M04 | `get_purchase_order` | `list_purchase_orders` | wrong_tool | expected get_purchase_order |
| M05 | `confirm_delivery` | `list_purchase_orders` | wrong_tool | expected confirm_delivery |
| M06 | `cancel_purchase_order` | `list_purchase_orders` | alt | acceptable instead of cancel_purchase_order |
| M07 | `import_csv` | `import_csv` | pass |  |
| M08 | `add_supplier_document` | `add_supplier_document` | pass |  |
| M09 | `show_inventory_dashboard` | `list_purchase_orders` | alt | acceptable instead of show_inventory_dashboard |
| M10 | `update_company_settings` | `update_company_settings` | pass |  |
| M11 | `list_company_members` | `list_company_members` | pass |  |
| M12 | `invite_member` | `invite_member` | pass |  |
| M13 | `list_audit_log` | `list_audit_log` | pass |  |
