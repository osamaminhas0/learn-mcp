# Step 09 notes: Generative UI with MCP Apps

**Live MCP URL:** https://learn-mcp-step-09.osama-minhas333.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png), [claude-3.png](screenshots/claude-3.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png), [chatgpt-4.png](screenshots/chatgpt-4.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

Three React widgets, served by the step 8 server as MCP Apps `ui://` resources:

| Widget | Opened by | What it does | Tools it calls back |
| --- | --- | --- | --- |
| Orders table (`ui://stockroom/v1/orders-table.html`) | `list_orders` | A table of orders with a matching-orders total. **Load more** fetches the next page with the same filters | `list_orders` (with the cursor) |
| Sales chart (`ui://stockroom/v1/sales-chart.html`) | `get_sales_summary` | Horizontal bars by month, product or customer, plus a details table | none |
| Order form (`ui://stockroom/v1/order-form.html`) | `open_order_form` (new, read-only) | Pick a customer, add product lines (1 to 20, quantity 1 to 1000), see an estimated total, press **Place order** | `create_order`, then `updateModelContext` so the model knows the order was placed |

How it fits together:

- `widgets/<name>/main.tsx` holds the React code. `widgets/shared/useStockroomWidget.ts` is one hook for all three: it connects with `useApp`, applies the host's theme and fonts with `useHostStyles`, honours `safeAreaInsets`, and gives the component the tool's input, its `structuredContent` and any error.
- `scripts/build-widgets.ts` bundles each widget with Vite and `vite-plugin-singlefile` into one HTML file, then writes `dist/widgets.generated.ts` (`WIDGET_HTML`), which the Worker and the tests import. `npm run build:widgets` runs it, and npm's `pre` scripts run it before `dev`, `test`, `typecheck` and `deploy`, so the Worker never ships an old widget.
- `src/server.ts` registers each page with `registerAppResource` (MIME type `text/html;profile=mcp-app`) and links the tools with `registerAppTool` and `_meta.ui.resourceUri`. `registerAppTool` is given `{ registerTool }`, the server's logging wrapper, so widget tools are logged like every other tool.
- Only standard MCP Apps APIs from `@modelcontextprotocol/ext-apps` are used. No `window.openai` and nothing Claude-only.

## Design decisions

- **The pages hold no data.** Every widget is static HTML; data reaches it only in a tool result, and every tool runs as the caller's company through `forTenant`. So one cached page is safe for every company, and `resources/read` gives company A and company B the same bytes (tested in `test/tenancy/cross-tenant.test.ts`).
- **The form doesn't decide anything.** It estimates the total from list prices, but `create_order` checks the customer, the products, the quantities and the duplicate rule again, and the database sets each line's price. A tampered widget can't place an order the tool wouldn't place from chat.
- **`open_order_form` is read-only and checks its prefill.** The model can pass what the user already said (a customer email, product names and quantities). The tool keeps only the entries that match the company's own customers and products, in the catalog's spelling, and never echoes back an email it doesn't recognize: the data matrix caught an early version that repeated another company's email back in its text.
- **The text answer stays.** Every widget tool still returns a text summary. Hosts without MCP Apps ignore `_meta.ui` and show that text, and `open_order_form` lists the customers and products so the model can collect an order in chat instead.
- **Versioned URIs** (`ui://stockroom/v1/...`): hosts cache widget pages, so a changed widget gets a new version in the URI instead of relying on a cache to expire.
- **Payload limits:** `list_orders` pages are at most 50 orders, `get_sales_summary` at most 25 groups, and the order form at most 200 customers and 200 products.

## Widget sizes

| Widget | HTML | Gzipped |
| --- | --- | --- |
| orders-table | 460 KB | 130 KB |
| sales-chart | 460 KB | 130 KB |
| order-form | 461 KB | 130 KB |

The pages are bigger than their own code because `ext-apps` validates every host message with Zod, and the bundle carries both React and Zod. Production mode didn't change this, because almost all of the size is those two libraries. It is fetched once per page and then cached, and the tool results themselves stay small. `test/widgets.test.ts` fails the build if a page goes over 600 KB, so a heavy new dependency is caught. A smaller bundle (Preact, or the plain `App` class without React) would be the next step if a host ever sets a size limit.

## Tests (141 passing when built; 145 after the 2026-12-10 audit fixes, run again 2026-12-11)
- `test/widgets.test.ts`: every widget tool links to its page in both the current `ui.resourceUri` key and the older flat key; every page is served with the MCP Apps MIME type, has no external script or stylesheet (the iframe sandbox would block them), and stays under the size limit; the text fallback works; `open_order_form` offers only the company's own customers and products, saves nothing, and filters its prefill; the order the form places still goes through `create_order`'s checks.
- `test/data-matrix.test.ts`: a new row for `open_order_form`. Called by company A with company B's customer email and product name, it shows only A's lists and drops both.
- `test/tenancy/cross-tenant.test.ts`: the old "no resources at all" test became "the only resources are the widget pages, the same for every company, with no data in them"; a guessed `ui://` URI with B's company ID is unknown.
- CI: `.github/workflows/step-09.yml` builds the widgets, type-checks the Worker and the widgets (`tsc -p widgets`), runs the tests against Postgres with pgvector, and runs the retrieval question set.

## Resources

| Resource | Name |
| --- | --- |
| Worker | `learn-mcp-step-09` |
| D1 (sign-in) | `learn-mcp-step-09-auth` |
| KV | `learn-mcp-step-09-tenant-kv` |
| Neon, shared | project `learn-mcp`, branches `step-09` (production) and `step-09-dev` |
| Neon, dedicated | project `stockroom-enterprise`, branches `step-09` (production) and `step-09-dev` |
| Hyperdrive | `learn-mcp-step-09` (shared), `learn-mcp-step-09-enterprise` (dedicated), both with caching off |

To make room for the step 9 branches I deleted the Neon branches `step-05-dev` and `step-06-dev` (only the dev branches; the production branches those steps are graded on are untouched).

## Trying it in Claude and ChatGPT

Connect `https://learn-mcp-step-09.osama-minhas333.workers.dev/mcp` as a custom connector in claude.ai and as a custom MCP server in ChatGPT. After signing up, run `npm run db:seed -- <email>` so your company has sales data.

1. **Table:** "Show me our orders from this year." The orders table appears; press **Load more** to page without asking the model.
2. **Chart:** "Chart our sales by product." The bar chart appears.
3. **Form:** "I want to place an order for Hassan Stores, 3 bags of Basmati Rice." The order form opens with the customer and line filled in. Change the quantity, press **Place order**, then ask "What did I just order?"
4. **Theme:** switch the host between light and dark mode; the widgets follow it.
5. **Fallback:** in a host without MCP Apps (or the MCP Inspector), the same prompts give text answers.

## Results

- **ChatGPT** (`chatgpt.png` to `chatgpt-4.png`, signed in as user 2): all three widgets rendered in the chat. The sales chart showed 12 products (141 orders, PKR 4,337,000). The orders table showed 141 matching orders, 20 per page, and **Load more** loaded the next 20. The order form opened already filled in with Hassan Stores (Karachi), Basmati Rice 5kg and quantity 3, with an estimated total of PKR 8,070. Nothing was saved because Place order was not pressed.
- **Claude** (`claude.png` to `claude-3.png`, signed in as user 1, after the fix below): asked "I want to place an order for Hassan Stores, 3 bags of Basmati Rice", Claude called `find_products`, then `list_orders` and `open_order_form` on step 9. Both widgets rendered in the chat: the orders table (Hassan Stores' 11 orders, PKR 401,550, 5 shown, with **Load more**) and the order form, filled in with Basmati Rice 5kg and quantity 3, with an estimated total of PKR 8,070. The customer was left as "Choose a customer…", so the user picks Hassan Stores before pressing Place order. Nothing was saved.
- **Found while testing:** the first `open_order_form` call left the form empty. The model passed "Basmati Rice" while the catalog name is "Basmati Rice 5kg", and it passed no customer email. The tool then dropped the unmatched line as designed, and a second call with the exact names worked. **Fixed:** `open_order_form` now also takes a `customer` name, and matches a partial product or customer name when exactly one entry of the company's own list contains it ("Basmati Rice" becomes "Basmati Rice 5kg"). A name that fits two entries, a name of under 3 letters, or a longer name such as "Brown Rice" for "Rice" is left for the user to pick. Matching only picks from the caller's own lists, and the data matrix checks that another company's customer name matches nothing and is never echoed back. The orders dated after today (9 to 28 December 2026) come from the step 5 sample data, not from this step.

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 145 tests in the Workers runtime, including the cross-tenant suite
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-09-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8795/mcp (widgets are rebuilt first)

npm run db:migrate:all -- --production          # Neon migrations on every tenant database, as the owner role
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run deploy                                  # learn-mcp-step-09 on Cloudflare
```

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, and **145 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## Practice
1 A, 2 B, 3 C, 4 D, 5 A, 6 B, 7 D, 8 C, 9 B, 10 C

## Reflection

What I learned: I learned how a tool can return both structured data and a useful interactive screen inside the conversation.
What was hard and how I got past it: The order form missed shortened product names. Matching an exact name first, then accepting a partial name only when one product matched, made it easier to use without guessing the wrong item.
What I will learn next on my own: I want to test widget loading, empty results and failed actions more thoroughly.
