# Eval results (step 21)

_Filled after the manual pass on staging, from the audit log. Pass = the expected tool (or an acceptable alternative from cases.json) was the first tool called._

| ID | Expected tool | Claude | ChatGPT | Notes |
| --- | --- | --- | --- | --- |
| S01 | `show_stock` | _pending_ | _pending_ | |
| S02 | `show_stock (or show_inventory_dashboard)` | _pending_ | _pending_ | |
| S03 | `list_suppliers` | _pending_ | _pending_ | |
| S04 | `record_stock_movement` | _pending_ | _pending_ | |
| S05 | `record_stock_movement` | _pending_ | _pending_ | |
| S06 | `open_reorder_form` | _pending_ | _pending_ | |
| S07 | `create_purchase_order` | _pending_ | _pending_ | |
| S08 | `list_purchase_orders` | _pending_ | _pending_ | |
| S09 | `import_csv` | _pending_ | _pending_ | |
| S10 | `get_import_status` | _pending_ | _pending_ | |
| S11 | `search_supplier_terms` | _pending_ | _pending_ | |
| S12 | `search_supplier_terms` | _pending_ | _pending_ | |
| M01 | `show_inventory_dashboard` | _pending_ | _pending_ | |
| M02 | `list_purchase_orders (or show_inventory_dashboard)` | _pending_ | _pending_ | |
| M03 | `approve_purchase_order (or list_purchase_orders)` | _pending_ | _pending_ | |
| M04 | `get_purchase_order` | _pending_ | _pending_ | |
| M05 | `confirm_delivery` | _pending_ | _pending_ | |
| M06 | `cancel_purchase_order (or list_purchase_orders)` | _pending_ | _pending_ | |
| M07 | `import_csv` | _pending_ | _pending_ | |
| M08 | `add_supplier_document` | _pending_ | _pending_ | |
| M09 | `show_inventory_dashboard (or list_purchase_orders)` | _pending_ | _pending_ | |
| M10 | `update_company_settings` | _pending_ | _pending_ | |
| M11 | `list_company_members` | _pending_ | _pending_ | |
| M12 | `invite_member` | _pending_ | _pending_ | |
| M13 | `list_audit_log` | _pending_ | _pending_ | |

**Totals:** Claude _/25, ChatGPT _/25. Record them for the release gate with `npm run release:gate -- --record claude=N/25 chatgpt=N/25`.
