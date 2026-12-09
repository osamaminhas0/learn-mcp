# Monthly review checklist

Load this only while writing the "What matters" part of a review.

## Revenue

- [ ] The month's revenue, orders and units, from `show_sales_dashboard` (the kpis panel; `get_sales_summary` group_by month on an older server).
- [ ] The change from last month, as a percentage: (this - last) / last x 100, rounded to a whole number. If last month had no sales, say "no sales last month" instead of a percentage.
- [ ] Against the playbook's monthly target, if the company has one: "x% of target".

## Products and customers

- [ ] The top three products by revenue and their share of the month.
- [ ] The top three customers by revenue.
- [ ] Any customer in last month's top five who is missing this month: a follow-up candidate.

## Large orders and sign-offs

- [ ] Orders with a total at or above the company's `sales_threshold`, by order reference.
- [ ] For each, the playbook sign-off step that applies, quoted as the company wrote it.

## Charts and tables

- Show ONE dashboard (`show_sales_dashboard`) with the review panels, and the orders table (`list_orders`) only if asked. Do not show more than two widgets: the summary text carries the rest.
- In hosts without MCP Apps, the tools' text answers are enough; do not draw ASCII charts.

## Tone

- Plain words, no jargon. Numbers with the currency label and thousands separators.
- Never blame a person by name. Describe what the numbers show.
