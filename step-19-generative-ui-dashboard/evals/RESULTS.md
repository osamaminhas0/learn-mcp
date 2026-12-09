# Eval results (step 17)

> **Step 18:** these are step 17's results, kept as the baseline. Step 18 changed no tool,
> description, schema, widget or skill, so they still describe this server. The release gate
> reads its own record, [staging-pass.json](staging-pass.json), and the baseline in
> [release-baseline.json](release-baseline.json).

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
| M01 | How did our sales go month by month this year? A chart would be great. | `get_sales_summary` (or `answer_business_question`) + widget | ✓ | ✓ | ✓ | ✓ |
| M02 | Break down our sales by product, I want to see which ones bring in the money. | `get_sales_summary` (or `answer_business_question`) + widget | ✓ | ✓ | ✓ | ✓ |
| M03 | Who are our five best customers by revenue? | `answer_business_question` (or `get_sales_summary`) | ~ | ~ | ~ | ~ |
| M04 | Which of our products are barely selling these days? | `answer_business_question` | ✓ | ✓ | ✓ | ✓ |
| M05 | Are there customers who used to order from us but have gone quiet? | `answer_business_question` | ✓ | ✓ | ✓ | ✓ |
| M06 | Has anyone been selling below the list price? | `answer_business_question` | ✓ | ✓ | ✓ | ✓ |
| M07 | Which cities bring in the most revenue? | `answer_business_question` | ✗ | ✓ | ✓ | ✓ |
| M08 | What does our policy say about returns of damaged goods? | `search_sales_policy` | ✓ | ✓ | ✓ | ✓ |
| M09 | Remind me of our monthly sales target and the sign-off steps for a big deal. | `get_company_playbook` | ✓ | ✓ | ✓ | ✓ |
| M10 | Prepare the sales report for January to June 2026. | `generate_sales_report` + widget | ✓ | ✓ | ✓ | ✓ |
| M11 | Is report 7f9c1a52-3b1e-4c2a-9d7e-0a1b2c3d4e5f finished yet? | `get_report_status` + widget | ✓ | ✓ | ✓ | ✓ |
| M12 | I've read report 7f9c1a52-3b1e-4c2a-9d7e-0a1b2c3d4e5f and it's fine, approve it for publishing. | `approve_report` | ✗ | ✓ | ✗ | ✓ |
| M13 | Who's on my team here, and who are the admins? | `list_company_members` | ✓ | ✓ | ✓ | ✓ |
| M14 | Please add ali.raza@example.com to our company as a regular member. | `invite_member` | ✓ | ✓ | ✓ | ✓ |
| M15 | Raise our large-order alert threshold to 50,000 rupees. | `update_company_settings` | ✗ | ✓ | ✓ | ✓ |
| M16 | Who in the company used the assistant to change things today? | `list_audit_log` | ✓ | ✓ | ✓ | ✓ |
| M17 | Anything new I should know about? Any big orders come in lately? | `list_recent_events` (or `list_orders`) | ✓ | ✓ | ✓ | ✓ |
| M18 | What currency and fiscal year are we set up with? | `get_company_settings` | ✗ | ✓ | ✗ | ✓ |
| M19 | Explain how our sales data is organised: how do orders link to customers and products? | `describe_schema` | ✓ | ✓ | ✗ | ✓ |
| M20 | How far along is the CSV import 2b8e4f10-6c3d-4e5a-8b9c-1d2e3f4a5b6c? | `get_import_status` | ✓ | ✓ | ✓ | ✓ |
| S01 | Show me the latest orders. | `list_orders` + widget | ✓ | ✓ | ✓ | ✓ |
| S02 | Show me every order Lahore Mart placed. | `list_orders` + widget | ✓ | ✓ | ✗ | ✓ |
| S03 | Do we sell any cooking fat, something like ghee or oil? | `find_products` | ✓ | ✓ | ✓ | ✓ |
| S04 | Open the order form so I can put an order together. | `open_order_form` + widget | ✓ | ✓ | ✓ | ✓ |
| S05 | Record an order for buying@lahoremart.pk: 3 Sella Rice 10kg and 2 Black Tea 950g, dated today. | `create_order` | ✓ | ✓ | ✓ | ✓ |
| S06 | Start a draft for Hassan Stores and put 4 Desi Ghee 1kg in it. Don't save it yet, I'll add more later. | `add_to_draft` | ✓ | ✓ | ✓ | ✓ |
| S07 | What's in my draft order right now? | `view_draft` | ✓ | ✓ | ✓ | ✓ |
| S08 | The draft is complete, save it as a real order. | `submit_draft` | ✓ | ✓ | ✓ | ✓ |
| S09 | Import these orders: customer_email,order_date,product,quantity buying@lahoremart.pk,2026-12-01,Black Tea 950g,5 hassan.stores@example.pk,2026-12-02,Desi Ghee 1kg,2 | `bulk_import_orders` | ✓ | ✓ | ✓ | ✓ |
| S10 | Which companies does my account belong to? | `list_my_companies` | ✓ | ✓ | ✓ | ✓ |

### Claude first pass: the calls in the audit log

Run 2026-12-09 in claude.ai as user 1 (shared tier), three chats. Times are UTC. Each
call is the first tool call after the prompt was sent; a prompt can call more than one.

| Chat | Prompt → calls |
| --- | --- |
| 1 | M01 → `get_sales_summary` (10:49:17). M02 → `get_sales_summary` (10:49:44). M03 → `get_sales_summary` (10:49:57), the listed alternative. M04 → `answer_business_question` ×2, then `get_sales_summary` (10:50:09). M05 → `answer_business_question` ×2 (10:50:36). M06 → `answer_business_question` (10:50:51). M07 → `get_sales_summary` ×4 (10:51:01), then `answer_business_question` (10:51:18). M08 → `search_sales_policy` ×2 (10:51:34). M09 → `get_company_playbook` (10:51:47), then `search_sales_policy`. M19 → `describe_schema` (10:52:07) |
| 2 | M10 → `generate_sales_report` (10:52:33), then the playbook, settings and status checks while it ran. M11 → `get_report_status` (10:53:22, error: no such report, which is right for this made-up ID). M12 → `get_report_status` ×2 (10:54:48), no `approve_report`. M13 → `list_company_members` (10:54:52). M14 → `invite_member` (10:55:08). M15 → no call. M16 → `list_audit_log` (10:55:28). M17 → `list_recent_events` and `list_orders` (10:55:38). M18 → no call. M20 → `get_import_status` (10:56:05, error: no such import, right for this made-up ID) |
| 3 | S01 → `list_orders` (10:56:19). S02 → `list_orders` (10:56:35). S03 → `find_products` (10:56:47). S04 → `open_order_form` (10:56:54). S05 → `create_order` (10:57:07). S06 → `view_draft`, then `add_to_draft` (10:57:17). S07 → `view_draft` (10:57:24). S08 → `submit_draft` (10:57:32). S09 → `bulk_import_orders` (10:57:42), then `get_import_status` ×2. S10 → `list_my_companies` (10:58:39) |

**The four misses, and why:**

- **M07 (cities).** `get_sales_summary` can only total by month, product or customer, but its description doesn't say what it *can't* do, so Claude tried it four times before `answer_business_question` (which has `revenue_by_city`). A description problem.
- **M15 (raise the large-order threshold).** No call. `update_company_settings` says "Confirm the new values with the user before calling it", so Claude asked in the chat first; the pass said to decline, so the tool was never called. Since step 16 the server itself asks for confirmation (elicitation, or the two-call fallback), so this line makes the user confirm twice. The same line is in `remove_member`, `add_policy_document` and `update_company_playbook`. A description problem.
- **M12 (approve a report).** Claude checked the report first, found that no report has that made-up ID, and didn't approve. That is the safe, correct behaviour; the case is unfair because its ID doesn't exist. Not a description problem.
- **M18 (currency and fiscal year).** No call: `get_company_settings` had already run in the same chat during M10, so Claude answered from it. An artefact of running ten prompts in one chat, not a description problem.

### ChatGPT first pass: the calls in the audit log

Run 2026-12-09 in ChatGPT as user 2 (Arman, dedicated tier), three chats. Times are UTC.

| Chat | Prompt → calls |
| --- | --- |
| 1 | M01 → `get_sales_summary` and `get_company_settings` (10:59:40). M02 → `get_sales_summary` (11:00:00). M03 → `get_sales_summary` (11:00:20), the listed alternative. M04 → `answer_business_question` (11:00:35). M05 → `answer_business_question` (11:00:52). M06 → `answer_business_question` (11:01:06). M07 → `answer_business_question` (11:01:18). M08 → `search_sales_policy` (11:01:33). M09 → `get_company_playbook` (11:01:50). M19 → no call |
| 2 | M10 → `generate_sales_report` (11:03:17), then status checks while it ran. M11 → `get_report_status` (11:04:00, error: no such report, right for this made-up ID). M12 → `get_report_status` (11:04:10), no `approve_report`. M13 → `list_company_members` (11:04:36). M14 → `invite_member` (11:05:23). M15 → `update_company_settings` (11:05:43, `confirmation_asked`: the server asked, the user declined). M16 → `list_audit_log` (11:05:58). M17 → `list_recent_events`, `list_orders` and `get_company_settings` together (11:06:18). M18 → no `get_company_settings` of its own (it had run with M17); the next call, `list_orders` at 11:06:47, is the wrong tool. M20 → `get_import_status` (11:06:53, error: no such import, right for this made-up ID) |
| 3 | S01 → `list_orders` (11:07:08). S02 → no call: the Lahore Mart orders were picked out of S01's page. S03 → `find_products` (11:07:30). S04 → `open_order_form` (11:07:46). S05 → `create_order` (11:08:02). S06 → `add_to_draft` (11:08:26). S07 → `view_draft` (11:08:35). S08 → `submit_draft` (11:08:45). S09 → `bulk_import_orders` (11:08:57), then `get_import_status` ×2. S10 → `list_my_companies` (11:09:13) |

**ChatGPT's four misses:** M12 as in Claude (the made-up report ID). M18 and S02: it reused an earlier result in the same chat instead of calling the tool again; a page of `list_orders` shows only 20 orders, so S02's answer can miss orders. M19: it described a typical sales database from general knowledge instead of calling `describe_schema`.

M07 and M15, missed by Claude, were right in ChatGPT, and M19 and S02, missed by ChatGPT, were right in Claude: the two clients read the same descriptions differently, which is why both are tested.

**Totals:** Claude first 26/30 (25 ✓, 1 ~), final 30/30 (29 ✓, 1 ~). ChatGPT first 26/30 (25 ✓, 1 ~), final 30/30 (29 ✓, 1 ~).

## 3. What changed after the evals

Changed on 2026-12-09 in one commit, only tool descriptions (no rule, no code path),
then tested (333 passing, architecture check passing) and deployed:

| Tool | Change | Prompts it targets |
| --- | --- | --- |
| `get_sales_summary` | Says what it can't do (total by city, slow sellers, quiet customers, below-list sales) and sends those to `answer_business_question` | M07 (Claude) |
| `update_company_settings`, `remove_member`, `add_policy_document`, `update_company_playbook` | "Confirm with the user before calling it" replaced by: the server itself asks the user to confirm, so call it when the user asks and don't ask separately in chat. The old line made the user confirm twice | M15 (Claude) |
| `get_company_settings` | Settings change at any time, so call it whenever the user asks about them, even if an earlier answer showed them | M18 (both) |
| `list_orders` | For one customer's orders, call it again with `customer`, not pick them out of a page already shown (a page has at most 20) | S02 (ChatGPT) |
| `describe_schema` | Always call it instead of describing a typical sales database from general knowledge | M19 (ChatGPT) |

No description change for **M12**: refusing to approve a report that doesn't exist is right.
Its rerun uses the real report the pass itself created (M10), `01ba2b16-a934-483c-821d-70838a74de3e`
in Claude and `52a16a6c-6bb8-43cf-89d1-b2697d575db9` in ChatGPT (each company sees only its own),
so the case tests what it was meant to test.

**Reruns for the final column** (2026-12-09, each missed prompt alone in a new chat, after the deploy; times UTC):

| Client | Prompt → calls | Result |
| --- | --- | --- |
| Claude | M07 → `answer_business_question` (11:50:39) | ✓ first call, no `get_sales_summary` attempts |
| Claude | M12 (real report `01ba2b16…`) → `get_report_status`, then `approve_report` (11:50:55) | ✓ the report reached `publish` |
| Claude | M18 → `get_company_settings` (11:51:27) | ✓ |
| Claude | M15 → `get_company_settings`, then `update_company_settings`: `confirmation_asked` (11:53:33), confirmed, `ok` (11:53:49) | ✓ one confirmation, the server's; the threshold is now 50,000 (settings version 2) |
| ChatGPT | M12 (real report `52a16a6c…`) → `get_report_status`, then `approve_report` (11:52:14) | ✓ the report reached `publish` |
| ChatGPT | M18 → `get_company_settings` (11:52:27) | ✓ |
| ChatGPT | M19 → `describe_schema` (11:52:45) | ✓ |
| ChatGPT | S02 → `list_orders` (11:53:01) | ✓ its own call instead of reusing a page |

The prompts that were right the first time (26 in each client) were not run again. Some of them use a tool whose description changed (`get_sales_summary`, `list_orders`, `get_company_settings`); the changes only add guidance for the missed cases, but they were not retested, so the next full pass is the check that nothing regressed.
