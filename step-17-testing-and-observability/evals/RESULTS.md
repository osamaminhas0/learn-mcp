# Eval results (step 17)

The eval set is `tool-cases.json`: 30 realistic prompts (20 from a manager, 10 from
staff), each with the tool the model should choose, the argument values that must be
right, and the widget that tool shows. `test/evals-contract.test.ts` checks in CI,
for free, that every case still names a real tool, real argument names and real enum
values, and that each expected widget is the one its tool really shows.

## 1. Automated run (Claude API)

`npm run evals` (`scripts/evals.ts`) signs in to the live server as a test-only
eval user, reads its real `tools/list`, and asks Claude each prompt with those tools
(no forced tool choice, so Claude's own choice is what is measured). It reads the
`tool_use` blocks, not the text, and grades each case `pass`, `alt` (an acceptable
second tool), `wrong_args`, `wrong_tool` or `no_tool`. With `--live` it also runs the
read-only cases end to end through the Claude API's **MCP connector**, so the server
itself is called. Each run writes `results/automated-<date>.md` and `.json` and prints
its cost; it fails below 90 percent.

| Run | Model | Choice passed | Live passed | Cost | File |
| --- | --- | --- | --- | --- | --- |
| Not run: no Claude API credits for this fork. The complete manual pass below replaces it; the script is written and its contract test runs in CI | | | | | |

## 2. Manual pass in each client

The prompts are in [MANUAL-PASS.md](MANUAL-PASS.md): three new chats per client (manager sales, manager operations, staff), only the step 17 connector on. Each call is matched to its prompt from the server audit log (tool, outcome, time). **First pass** is
the first try; **Final** is after any fix to a tool description (the fix is named
below the table). `✓` right tool (and widget), `~` acceptable alternative, `✗` wrong
tool or no tool. Claude: user 1, shared tier. ChatGPT: user 2, dedicated tier.

| ID | Prompt | Expected | Claude first | Claude final | ChatGPT first | ChatGPT final |
| --- | --- | --- | --- | --- | --- | --- |
| M01 | How did our sales go month by month this year? A chart would be great. | `get_sales_summary` (or `answer_business_question`) + widget |  |  |  |  |
| M02 | Break down our sales by product, I want to see which ones bring in the money. | `get_sales_summary` (or `answer_business_question`) + widget |  |  |  |  |
| M03 | Who are our five best customers by revenue? | `answer_business_question` (or `get_sales_summary`) |  |  |  |  |
| M04 | Which of our products are barely selling these days? | `answer_business_question` |  |  |  |  |
| M05 | Are there customers who used to order from us but have gone quiet? | `answer_business_question` |  |  |  |  |
| M06 | Has anyone been selling below the list price? | `answer_business_question` |  |  |  |  |
| M07 | Which cities bring in the most revenue? | `answer_business_question` |  |  |  |  |
| M08 | What does our policy say about returns of damaged goods? | `search_sales_policy` |  |  |  |  |
| M09 | Remind me of our monthly sales target and the sign-off steps for a big deal. | `get_company_playbook` |  |  |  |  |
| M10 | Prepare the sales report for January to June 2026. | `generate_sales_report` + widget |  |  |  |  |
| M11 | Is report 7f9c1a52-3b1e-4c2a-9d7e-0a1b2c3d4e5f finished yet? | `get_report_status` + widget |  |  |  |  |
| M12 | I've read report 7f9c1a52-3b1e-4c2a-9d7e-0a1b2c3d4e5f and it's fine, approve it for publishing. | `approve_report` |  |  |  |  |
| M13 | Who's on my team here, and who are the admins? | `list_company_members` |  |  |  |  |
| M14 | Please add ali.raza@example.com to our company as a regular member. | `invite_member` |  |  |  |  |
| M15 | Raise our large-order alert threshold to 50,000 rupees. | `update_company_settings` |  |  |  |  |
| M16 | Who in the company used the assistant to change things today? | `list_audit_log` |  |  |  |  |
| M17 | Anything new I should know about? Any big orders come in lately? | `list_recent_events` (or `list_orders`) |  |  |  |  |
| M18 | What currency and fiscal year are we set up with? | `get_company_settings` |  |  |  |  |
| M19 | Explain how our sales data is organised: how do orders link to customers and products? | `describe_schema` |  |  |  |  |
| M20 | How far along is the CSV import 2b8e4f10-6c3d-4e5a-8b9c-1d2e3f4a5b6c? | `get_import_status` |  |  |  |  |
| S01 | Show me the latest orders. | `list_orders` + widget |  |  |  |  |
| S02 | Show me every order Lahore Mart placed. | `list_orders` + widget |  |  |  |  |
| S03 | Do we sell any cooking fat, something like ghee or oil? | `find_products` |  |  |  |  |
| S04 | Open the order form so I can put an order together. | `open_order_form` + widget |  |  |  |  |
| S05 | Record an order for buying@lahoremart.pk: 3 Sella Rice 10kg and 2 Black Tea 950g, dated today. | `create_order` |  |  |  |  |
| S06 | Start a draft for Hassan Stores and put 4 Desi Ghee 1kg in it. Don't save it yet, I'll add more later. | `add_to_draft` |  |  |  |  |
| S07 | What's in my draft order right now? | `view_draft` |  |  |  |  |
| S08 | The draft is complete, save it as a real order. | `submit_draft` |  |  |  |  |
| S09 | Import these orders: customer_email,order_date,product,quantity buying@lahoremart.pk,2026-12-01,Black Tea 950g,5 hassan.stores@example.pk,2026-12-02,Desi Ghee 1kg,2 | `bulk_import_orders` |  |  |  |  |
| S10 | Which companies does my account belong to? | `list_my_companies` |  |  |  |  |

**Totals:** Claude first _/30, final _/30. ChatGPT first _/30, final _/30.

## 3. What changed after the evals

_Filled in after the runs: each tool description or tool-set change, the case that
caused it, and the result after it._
