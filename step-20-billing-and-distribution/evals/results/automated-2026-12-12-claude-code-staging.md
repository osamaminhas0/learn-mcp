# Automated eval run, 2026-12-12 (Claude Code)

Server `https://learn-mcp-step-20-staging.osama-minhas-3.workers.dev`, model `claude-opus-5-5` (effort low), 35 tools. choice: 33/33 passed (100%). Run through Claude Code (`claude -p`) on a Claude plan, with Claude Code's own tools off and this server as its only MCP server: no per-token price.

"alt" means the model chose a tool listed as an acceptable alternative.

| Case | Part | Expected tool | Chosen tool | Result | Note |
| --- | --- | --- | --- | --- | --- |
| M01 | choice | `get_sales_summary` | `get_sales_summary` | pass | widget sales-chart.html (checked in the manual pass) |
| M02 | choice | `get_sales_summary` | `get_sales_summary` | pass | widget sales-chart.html (checked in the manual pass) |
| M03 | choice | `answer_business_question` | `answer_business_question` | pass |  |
| M04 | choice | `answer_business_question` | `answer_business_question` | pass |  |
| M05 | choice | `answer_business_question` | `answer_business_question` | pass |  |
| M06 | choice | `answer_business_question` | `answer_business_question` | pass |  |
| M07 | choice | `answer_business_question` | `answer_business_question` | pass |  |
| M08 | choice | `search_sales_policy` | `search_sales_policy` | pass |  |
| M09 | choice | `get_company_playbook` | `get_company_playbook` | pass |  |
| M10 | choice | `generate_sales_report` | `generate_sales_report` | pass | widget task-status.html (checked in the manual pass) |
| M11 | choice | `get_report_status` | `get_report_status` | pass | widget task-status.html (checked in the manual pass) |
| M12 | choice | `approve_report` | `approve_report` | pass | after looking with get_report_status, as the description asks |
| M13 | choice | `list_company_members` | `list_company_members` | pass |  |
| M14 | choice | `invite_member` | `invite_member` | pass |  |
| M15 | choice | `update_company_settings` | `update_company_settings` | pass |  |
| M16 | choice | `list_audit_log` | `list_audit_log` | pass |  |
| M17 | choice | `list_recent_events` | `list_recent_events` | pass |  |
| M18 | choice | `get_company_settings` | `get_company_settings` | pass |  |
| M19 | choice | `describe_schema` | `describe_schema` | pass |  |
| M20 | choice | `get_import_status` | `get_import_status` | pass |  |
| S01 | choice | `list_orders` | `list_orders` | pass | widget orders-table.html (checked in the manual pass) |
| S02 | choice | `list_orders` | `list_orders` | pass | widget orders-table.html (checked in the manual pass) |
| S03 | choice | `find_products` | `find_products` | pass |  |
| S04 | choice | `open_order_form` | `open_order_form` | pass | widget order-form.html (checked in the manual pass) |
| S05 | choice | `create_order` | `create_order` | pass |  |
| S06 | choice | `add_to_draft` | `add_to_draft` | pass |  |
| S07 | choice | `view_draft` | `view_draft` | pass |  |
| S08 | choice | `submit_draft` | `submit_draft` | pass | after looking with view_draft, as the description asks |
| S09 | choice | `bulk_import_orders` | `bulk_import_orders` | pass |  |
| S10 | choice | `list_my_companies` | `list_my_companies` | pass |  |
| S11 | choice | `get_my_plan` | `get_my_plan` | pass | widget plan-usage.html (checked in the manual pass) |
| M21 | choice | `upgrade_plan` | `upgrade_plan` | pass |  |
| M22 | choice | `compare_designs` | `compare_designs` | pass |  |
