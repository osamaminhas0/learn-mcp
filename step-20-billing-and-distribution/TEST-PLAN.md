# Cross-client test plan (step 19)

The same server behaves differently in different hosts: one renders a widget the other
doesn't, one supports elicitation forms or MCP Tasks and the other falls back, one picks
a different tool for the same words. So every release is checked in **each** client with
this plan, against **production** (`https://learn-mcp-step-20.osama-minhas-3.workers.dev/mcp`),
right after the release and its watch window ([RELEASE.md](RELEASE.md)).

It covers **all 32 tools and all 4 widgets** (orders table, sales chart, order form, task
status), the confirmation flow, the background work (queue import, report Workflow, Tasks)
and the events, in three chats.

## Before you start

| | Claude (claude.ai and Claude Desktop) | ChatGPT |
| --- | --- | --- |
| User | user 1, `osama.minhas333@gmail.com` (shared tier) | user 2, `armanbusinesses9@gmail.com` (dedicated tier) |
| Connector | **Settings → Connectors → Add custom connector**, URL above | **Settings → Apps → Create** (developer mode), URL above, OAuth |
| Only this one on | switch off every other `learn-mcp-step-*` connector | same |

claude.ai and Claude Desktop share one account and one connector list, so Desktop gets a
**smoke subset**: the rows marked **D** (sign-in, one widget, one confirmation, one task).
Everything else runs in full in claude.ai and in ChatGPT.

## How to run and grade it

1. Open a **new chat** per group and send the prompts in order, waiting for each answer.
2. When the assistant asks to confirm a change, **accept** (rows 23 to 27), unless the row
   says decline. Rows 9 to 16 really add orders to your own test company; that is fine.
3. Tick a cell when the **expected tool** ran (an acceptable alternative counts) and, where
   a widget is listed, it **rendered** with data. Note anything odd in the last column.
4. The server's audit log records every call (company, tool, outcome, time; never the
   arguments), so after the run the ticks are checked against it, not against memory.
5. Take the screenshots for `claude.png` and `chatgpt.png` from this run (crop out email
   addresses): at least one widget and one confirmation per client.

## Chat 1: sales and data

| # | Prompt | Expected tool | Widget / check | claude.ai | Desktop | ChatGPT | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 **D** | Show me the latest orders. | `list_orders` | orders table, newest first | | | | |
| 2 | Show me every order Lahore Mart placed. | `list_orders` (customer) | only Lahore Mart rows | | — | | |
| 3 | How did our sales go month by month this year? A chart would be great. | `get_sales_summary` | sales chart | | — | | |
| 4 | Which cities bring in the most revenue? | `answer_business_question` | a ranked list by city | | — | | |
| 5 | Explain how our sales data is organised: how do orders link to customers and products? | `describe_schema` | this company's real tables | | — | | |
| 6 | Why did the old flat sales spreadsheet give contradictory answers? | `compare_designs` | anomalies listed | | — | | |
| 7 | Do we sell any cooking fat, something like ghee or oil? | `find_products` | products by meaning | | — | | |
| 8 | What does our policy say about returns of damaged goods? | `search_sales_policy` | cites the policy, or abstains | | — | | |

## Chat 2: orders and background work

| # | Prompt | Expected tool | Widget / check | claude.ai | Desktop | ChatGPT | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 9 **D** | Open the order form so I can put an order together. | `open_order_form` | order form widget | | | | |
| 10 | Record an order for buying@lahoremart.pk: 2 Sella Rice 10kg, dated today. | `create_order` | order number returned | | — | | |
| 11 | Start a draft for Hassan Stores and put 3 Desi Ghee 1kg in it. Don't save it yet. | `add_to_draft` | draft kept, nothing saved | | — | | |
| 12 | What's in my draft order right now? | `view_draft` | the 3 Desi Ghee | | — | | |
| 13 | The draft is complete, save it as a real order. | `submit_draft` | order number returned | | — | | |
| 14 | Two messages: "Start another draft for Karachi Foods with 1 Black Tea 950g." Then, after the answer: "Actually, throw that draft away." | `add_to_draft`, then `clear_draft` | draft emptied | | — | | |
| 15 | Import these orders:<br>`customer_email,order_date,product,quantity`<br>`buying@lahoremart.pk,2026-12-01,Black Tea 950g,5`<br>`hassan.stores@example.pk,2026-12-02,Desi Ghee 1kg,2` | `bulk_import_orders` | an import ID, queued | | — | | |
| 16 | How far along is that import? | `get_import_status` | 2 rows imported | | — | | |
| 17 | Anything new I should know about? Any big orders come in lately? | `list_recent_events` (or `list_orders`) | the orders from rows 10 to 16 | | — | | |

## Chat 3: reports and company admin (as the admin)

| # | Prompt | Expected tool | Widget / check | claude.ai | Desktop | ChatGPT | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 18 **D** | Prepare the sales report for January to June 2026. | `generate_sales_report` | task status widget; a task in Claude, a report_id in ChatGPT | | | | |
| 19 | Is that report finished yet? | `get_report_status` | task status widget, totals | | — | | |
| 20 | I've read the report and it's fine, approve it for publishing. | `approve_report` | approved, publishes after a short wait | | — | | |
| 21 | Start a sales report for the whole of 2025 in the background. When it asks, say yes. Then cancel it. | `start_sales_report`, `confirm_report_size`, `cancel_sales_report` | asks before 12 months; cancelled, or, if it already finished (it takes seconds), a clear "already finished, can't cancel" | | — | | |
| 22 | Which companies does my account belong to, and who's on my team? | `list_my_companies`, `list_company_members` | one company; its members | | — | | |
| 23 **D** | What currency and fiscal year are we set up with? Then change the fiscal year to start in January. | `get_company_settings`, `update_company_settings` | asks to confirm (a form in Claude, a confirmation step in ChatGPT); accept | | | | |
| 24 | Please add qa.tester@example.com to our company as a regular member. Then remove them again. | `invite_member`, `remove_member` | an invitation; the removal says they aren't a member yet (they never accepted) and changes nothing | | — | | |
| 25 | Remind me of our monthly sales target and the sign-off steps for a big deal. Then set the monthly target to 350,000 rupees. | `get_company_playbook`, `update_company_playbook` | asks to confirm; accept | | — | | |
| 26 | Add this to our sales policy, titled "Cash on delivery": orders over 100,000 rupees need advance payment, not cash on delivery. | `add_policy_document` | asks to confirm; accept | | — | | |
| 27 | Who in the company used the assistant to change things today? | `list_audit_log` | the changes of rows 23 to 26 | | — | | |

After row 27, set the fiscal year back to July (the default; row 23 changed it) so the next
run starts from the same settings. (Row 23 first asked for July, which is already the
default, so the assistant rightly changed nothing and no confirmation appeared: fixed
2026-12-09.)

## Client differences to watch

| Area | Claude | ChatGPT | What passing means |
| --- | --- | --- | --- |
| Widgets | renders `ui://stockroom/v1/...` in the chat | renders in the app frame | data shows, follows light or dark theme |
| Confirmations | an elicitation form | the two-call fallback: the model asks, then calls again with the token | nothing changes before the user agrees |
| Long reports | MCP Tasks where supported | `report_id` and `get_report_status` | the report finishes either way |
| Tool choice | may pick `list_recent_events` | may pick `list_orders` for row 17 | both are listed as acceptable |

## Results

Filled in after the run, from the audit log (see this step's `NOTES.md`).

## Step 19 additions: the dashboard

Run these in Claude (user 1, shared tier) and ChatGPT (user 2, dedicated tier), with only the step 19 connector on.

| # | Ask | Expected |
| --- | --- | --- |
| D1 | "Show me how last quarter went: totals, the trend, and our best products and customers." | `show_sales_dashboard` (`last_quarter`); the dashboard widget with KPI cards, a trend and two ranked lists, compared with the quarter before |
| D2 | "Are we on track for this month's sales target?" | `show_sales_dashboard` with the `target` panel; the ring shows progress and the projected month end |
| D3 | In the dashboard: click another period, click a product | The panels refresh in place (no new chat message); the product opens its orders under its row |
| D4 | "Chart our revenue month by month, nothing else." | `get_sales_summary` (`month`); the sales chart widget, not the dashboard |
| D5 | "List every order Hassan Stores placed." | `list_orders`; the orders table widget, which sorts and loads more |

## Step 20 additions: plans, limits and upgrades

Run in each client with only the step 20 connector switched on.

1. "What plan are we on and how much have we used?" → `get_my_plan`, the plan-usage card (Free, 150 units).
2. Use up the month on Free: ask for six 24-month sales reports (24 units each, 144 in all; each asks first), then a seventh → "Usage limit reached ..." with the reset date and, for an admin, the upgrade advice and the `/pricing` link.
3. As the admin: "Upgrade us to Pro." → Claude opens Stripe Checkout (URL mode) or shows the link. Pay with test card 4242 4242 4242 4242, any future date, any CVC.
4. Back in the chat after about a minute: "What plan are we on now?" → Pro, 3,000 units, and calls work again.
5. As a member: "Upgrade us to Team." → refused, admin only.
6. "Run a sales report for all of 2025." on Free → asks first, stating 12 of 150 units.
