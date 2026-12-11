# The intent-driven sales dashboard (from step 19)

A manager asks in plain words ("how did we do last quarter?") and the model builds
the screen: it picks the panels from a small library of approved, well-described
parts, and the server fills them with live data for the caller's company only.
Nobody navigates a menu, and the model never writes page code (the "approved
parts" design of book lesson 20.10, not an open screen).

## Architecture

```
user intent ──> model ──> show_sales_dashboard(period, panels[], title?)
                               │   (read-only, stockroom:read)
                               ▼
              src/dashboard.ts  ── one read-only forTenant transaction ──> Neon
                │                  (totals, trend, top products/customers, cities,
                │                   recent orders, imports, reports, playbook target)
                ├── getCompanySettings  (large-order threshold, currency label; KV cache)
                └── UserState Durable Object (the caller's own draft order)
                               │
                               ▼
              structuredContent { title, period, previous, panels[] } + short text
                               │
                               ▼
              ui://stockroom/v2/sales-dashboard.html  (React, composed from
              widgets/shared/ui.tsx: KpiCard, TrendChart, BarList, DataTable,
              TargetRing, StatusList, Segmented, Drawer)
```

- **One tool, many screens.** `show_sales_dashboard` takes a list of 1 to 6 panel
  names from a fixed enum. Each panel's description says what question it answers,
  so the model composes the screen from intent. The server only fills panels it
  knows; it never renders text from the model as markup.
- **Each panel reads the store that owns it** (practice question 6): Neon for sales,
  imports and reports; the user's Durable Object for the draft; KV-cached settings
  for the large-order threshold; the playbook table for the monthly target.
- **Tenant isolation.** No input names a company or user. The company comes from the
  verified token (`ctx`), every query runs in `forTenant(ctx)` with `org_id = $1`
  and row-level security, and the draft comes from the Durable Object named from
  the verified company and user. Widget clicks (`callServerTool`) run as the same
  user through the host, so they are scoped the same way.
- **Small payloads** (practice question 7). The server totals; the widget gets at
  most 31 trend points per series, 8 rows per list and 5 imports or reports.
- **What the model knows** (lesson 20.8). The tool result's text summarises the
  numbers on screen. When the user changes the period or the panels inside the
  widget, the widget tells the model with `updateModelContext`, so a follow-up
  question ("why did it drop?") is about what the user is looking at.
- **Untrusted text** (lesson 20.7). Customer, product and city names are rendered
  by React as text, never as HTML, and the text for the model marks them as data
  (`untrusted()`).

## The widget library

| Part | Used for | Where |
| --- | --- | --- |
| KPI card | a number, its change from the previous period, a sparkline | dashboard `kpis` |
| Trend chart | revenue over time, this period against the previous one, hover tooltips | dashboard `revenue_trend` |
| Bar list | ranked shares (products, customers, cities); click a bar to drill into its orders | dashboard, sales chart |
| Data table | sortable rows, large-order badges, load more | dashboard `recent_orders`, drill-down, orders table |
| Target ring | progress to the monthly target, with the month's pace | dashboard `target` |
| Status list | imports and reports with progress bars and state pills | dashboard `imports`, `reports` |
| Form | placing an order (`open_order_form`) | order form |
| Report | a report run's live status, then the report (`generate_sales_report`) | task status |

All parts take their text and background colours from the host (light or dark,
Claude or ChatGPT) and add one accent palette that reads in both.

## Ten intents and what they produce

| # | The user says | Tools (and skill) | Panels / widget |
| --- | --- | --- | --- |
| 1 | "How did we do last quarter?" | `show_sales_dashboard` (last_quarter) | kpis, revenue_trend, top_products, top_customers |
| 2 | "Are we on track for this month's target?" | `show_sales_dashboard` (this_month) | target, kpis, revenue_trend |
| 3 | "Who are our biggest customers this year?" | `show_sales_dashboard` (year_to_date) | top_customers, kpis |
| 4 | "Which cities buy the most?" | `show_sales_dashboard` | cities, kpis |
| 5 | "Show me the latest big orders" | `show_sales_dashboard` | recent_orders (large ones flagged by the company's threshold) |
| 6 | "What's in my draft, and did my imports finish?" | `show_sales_dashboard` | draft_order, imports |
| 7 | "Where are my sales reports?" | `show_sales_dashboard` | reports |
| 8 | "Give me my morning overview" | `show_sales_dashboard` (this_month) | kpis, target, recent_orders, draft_order, imports, reports |
| 9 | "Do the monthly sales review for November" | skill `monthly-sales-review`, then `show_sales_dashboard` (custom month) and `search_sales_policy` if needed | kpis, revenue_trend, top_products, top_customers, target, recent_orders, then a written review |
| 10 | "Sales by product as a chart, all time" | `get_sales_summary` (group_by product) | the sales chart widget |
| 11 | "I want to place an order for Lahore Mart" | `open_order_form` | the order form widget |
| 12 | "Build the report for the last 6 months" | `generate_sales_report` | the report (task status) widget |

Intents 10 to 12 keep their own single-purpose widgets: a fixed screen is better
when the user wants one exact thing (a form to fill, a report to follow).

## Where a fixed UI is better

See NOTES.md, "Retrospective".
