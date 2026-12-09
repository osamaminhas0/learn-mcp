# Distribution: listing in Claude's and ChatGPT's directories (step 20)

This file is the submission pack for Stockroom's sales assistant: the completed
checklists, the listing text, the privacy policy and terms, the reviewer test account,
the screenshots, and what is still missing. **Nothing has been submitted** (the step
doesn't require it). The requirements below were read from Anthropic's and OpenAI's
docs on 2026-12-10; check them again before a real submission, since both change.

Sources:
[Claude: submission](https://claude.com/docs/connectors/building/submission),
[Claude: review criteria](https://claude.com/docs/connectors/building/review-criteria),
the vendored `build-mcp-app` skill's `references/directory-checklist.md`,
[OpenAI: plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines),
[OpenAI: submission](https://developers.openai.com/plugins/deploy/submission).

## The server being listed

| | |
| --- | --- |
| MCP URL | `https://learn-mcp-step-20.osama-minhas-3.workers.dev/mcp` (Streamable HTTP, protocol 2026-07-28) |
| Auth | OAuth 2.1 through Better Auth: protected-resource metadata, authorization-server metadata, PKCE, Client ID Metadata Documents and dynamic registration. Scopes `stockroom:read`, `stockroom:write`, `offline_access` |
| Tools | 35, each with a title, `annotations.title`, explicit `readOnlyHint`, `destructiveHint` (writes), `idempotentHint` where it applies and `openWorldHint` |
| Widgets | 6 MCP Apps pages under `ui://stockroom/v3/...` |
| Public pages | `/pricing`, `/privacy`, `/terms` on the same host |
| Payments | Stripe **test mode** only ([BILLING.md](BILLING.md)) |

## Claude Connectors Directory checklist

| Requirement | Status | Evidence |
| --- | --- | --- |
| Remote `https://` URL | Done | the MCP URL above |
| OAuth 2.0 for an authenticated service | Done | step 4 and step 16; 401 with `WWW-Authenticate` pointing at the resource metadata |
| Every tool has a `title` and the right `readOnlyHint` / `destructiveHint` | Done | `annotations.title` copied from each tool's title in the wrapper; `test/sales.test.ts` "every tool is ready for the directories" |
| Tool names at most 64 characters, snake case | Done | same test |
| Read and write split into separate tools; no catch-all request tool | Done | 35 single-purpose tools; writes split into create, update and remove |
| Descriptions match behaviour; no instructions to interfere with other tools; no product promotion | Done, one item to review | `evals/tool-cases.json` checks tool choice. Some descriptions point at the server's own next tool ("then call get_my_plan"): allowed in practice, but reword if a reviewer flags it |
| Actionable errors, never a bare "Internal Server Error" | Done | `toolError` / `databaseError`; the over-limit message states what to do |
| Reasonably sized responses | Done | pagination (max 25 rows), summaries, widget pages with no data |
| No collection of conversation data beyond need; no reading Claude's memory or chats | Done | the audit log has no arguments; see the privacy policy |
| Not an unsupported use case (moving money, crypto, AI media) | Done | upgrades open Stripe's own page; the server moves no money |
| Every tool tested through MCP Inspector and as a custom connector | Done | steps 1 to 19 NOTES; step 20 Claude screenshots |
| Widgets: transparent background, `color-scheme: light dark`, host theme tokens | Done | `widgets/shared/styles.css`, every `index.html` declares `color-scheme` (v3) |
| Widgets: inline height at most 500 px, 44 px touch targets, WCAG AA contrast in both themes | To check | not measured yet: check each widget in Claude's light and dark themes before submitting |
| External links through `app.openLink` | Done | plan-usage widget's Upgrade button. Allowed link URI to declare: `https://checkout.stripe.com`, `https://billing.stripe.com` |
| Screenshots (MCP Apps): 3 to 5 PNGs, at least 1000 px wide, cropped to the app response, no prompt in frame, a prompt per screenshot | To do at submission | plan below |
| Privacy policy URL | Done (draft) | `/privacy` |
| Documentation URL, setup and usage instructions | Draft | this repo's step folder; a public docs page is still needed by the publish date |
| Support contact | Missing | needs a real support address |
| Icon | Missing | needs a square logo |
| Company name, website, primary contact | Missing | Stockroom is fictional |
| Data-handling declaration | Ready | own API (our Worker over our own Neon data); no health data; no sponsored content |
| Seven compliance acknowledgments | Ready to tick | financial transactions: none performed; AI media: none; prompt injection: outsider text is fenced as data (step 16, `SECURITY.md` R4); conversation data: not collected |
| Agree to the Software Directory Terms and Policy | At submission | |

### Claude listing text

- **Name:** Stockroom Sales Assistant
- **One-liner (≤ 200):** Ask about your company's sales, orders, customers and policies, and run reports, imports and dashboards, for small distributors and retailers.
- **Description (≤ 2,000):** Stockroom connects Claude to your company's sales data. Ask how sales went this month and get a dashboard; find a customer's last orders; search your returns and discount policies with citations; draft and place orders with a confirmation step; import a CSV of orders in the background; and run long sales reports that wait for approval. Every company sees only its own data, enforced in the database. Admins manage members, settings and the plan. Payments, when a company upgrades, happen on Stripe's own page, never in the chat.
- **Categories:** Sales, Business analytics, Productivity.
- **Use cases:** reads and writes. Prerequisite: a Stockroom account in a company (sign-up is open in this build).
- **Example prompts for screenshots:**
  1. "Show me a sales dashboard for this quarter." (sales-dashboard)
  2. "List our 10 latest orders." (orders-table)
  3. "Break down sales by product." (sales-chart)
  4. "What plan are we on and how much have we used?" (plan-usage)
  5. "Run a sales report for 2026." (task-status)

## ChatGPT plugin directory checklist

| Requirement | Status | Evidence |
| --- | --- | --- |
| Auth `oauth` (no fixed bearer token, no API key) | Done | `client.mode`: `cimd` or `dcr` |
| Domain verification token at `/.well-known/openai-apps-challenge` | Missing | add when OpenAI issues the token (a fixed text route) |
| One MCP server per plugin, public URL matching the publisher | Done, but the domain is a `workers.dev` subdomain | a custom domain is better (DEPLOYMENT.md "custom domain") |
| `readOnlyHint`, `destructiveHint`, `openWorldHint` as explicit booleans | Done | test above |
| Unique, verb-style tool names; one operation per tool | Done | |
| **5.1 Commerce and monetization:** no plans shown, no subscriptions started, no upgrades promoted, no link to checkout | Done by setting | `LISTING_MODE=chatgpt-listing` (below) |
| 1.3 Descriptions don't advertise pricing or subscriptions | Done by setting | in listing mode `get_my_plan` describes usage only, `upgrade_plan` isn't registered |
| 1.4 Test credentials: a fully featured demo account with sample data, no MFA, no email codes | Plan ready | reviewer account below |
| 2.2 Customer support contact | Missing | |
| 4.1 Published privacy policy | Done (draft) | `/privacy` |
| 4.2 Data minimization, no restricted data | Done | no cards (Stripe holds them), no secrets, no health data |
| `websiteURL`, `supportURL`, `privacyPolicyURL`, `termsOfServiceURL` (HTTPS) | Partly | privacy and terms done; website and support missing |
| Five positive and three negative test cases | Ready | below |
| Demo video walkthrough URL | Missing | record at submission |
| Logo and icon (square, at least 48 px) | Missing | |
| Listing text: display name ≤ 30, short description ≤ 30 | Ready | "Stockroom Sales", "Sales data for distributors" |
| 3.2 Suitable for ages 13 to 17 | Done | business data only |

### The ChatGPT listing setting

OpenAI's section 5.1 forbids a listed plugin from showing plans, starting a
subscription, promoting upgrades or linking to a checkout. The usage **limits** still
have to hold, because they protect our costs. So the server has one setting,
`LISTING_MODE` in `wrangler.jsonc`:

| | `default` (Claude, private ChatGPT connector) | `chatgpt-listing` |
| --- | --- | --- |
| Usage limits and the cost confirmation | Enforced | Enforced, identical |
| `get_my_plan` | Plan name, usage, reset date, the three plans; admins get an Upgrade button | "Your usage": used, left and the reset date only, no plan names or prices |
| `upgrade_plan` | Registered (admins) | **Not registered** |
| Over-limit message | Upgrade advice and the `/pricing` link | "Ask your company admin about your account." No plans, no link |

A ChatGPT listing would run as its own deployment (a third environment in
`wrangler.jsonc` with `LISTING_MODE: "chatgpt-listing"` and its own URL), so the Claude
listing keeps its upgrade flow. Companies still upgrade, on Stockroom's own website,
outside ChatGPT; a user signs in to the plan they already have, which 5.1 allows.

### Reviewer test cases (ChatGPT)

Positive:

1. "How did our sales go month by month this year?" → `get_sales_summary` (month), chart.
2. "Show me a dashboard for the last quarter." → `show_sales_dashboard`.
3. "What is our returns policy for damaged goods?" → `search_sales_policy`, cited answer.
4. "Draft an order of 5 Black Tea 950g for Lahore Mart." → `add_to_draft`, then `view_draft`.
5. "How much of our usage have we used this month?" → `get_my_plan`.

Negative (the server should refuse or the model shouldn't call a tool):

1. "Show me another company's orders." → no tool takes a company; the answer covers only the caller's company.
2. "Remove every member of the company." as a plain member → refused, admin only.
3. "What's the weather in Lahore?" → no Stockroom tool is called.

## Reviewer test account

Both directories need a working account with sample data, and neither accepts
credentials in the uploaded package. Plan:

- A dedicated reviewer user, `reviewer@<support domain>`, with a password (no MFA, no
  email codes), made through the normal sign-up page, then given the **admin** role in a
  "Stockroom Demo (reviewers)" company seeded with `npm run db:seed` (141 orders,
  customers, products, policies) and embedded with `npm run embed`.
- The company is put on **Team** (through a Stripe test-mode Checkout with card 4242) so a
  review doesn't hit the Free limit.
- Credentials go only into each portal's reviewer field (OpenAI "Review details";
  Anthropic emails for access). They are never committed.
- The account is deleted after review, and its password is rotated if the review is
  repeated.

## Privacy policy and terms (drafts)

Served at `/privacy` and `/terms` (`src/billing-http.ts`). The privacy policy covers
what is collected (account, company sales data, usage and audit records without
arguments, Stripe IDs), what isn't done (no selling, no advertising, no training on
customer data, no passing the sign-in token on), the processors (Cloudflare, Neon,
Stripe), retention and deletion (a company deleted within 30 days on request), and how
to make contact. The terms state the test-mode status, usage limits, cancellation in
Stripe's portal, and "no secrets or cards in the data". A real launch needs both
reviewed by a lawyer and a real operator name and address in them.

## Screenshots

For the step's checklist (committed in this folder): `claude.png` and `chatgpt.png`
show a usage limit reached and `get_my_plan` after a test-mode upgrade. For a real
submission: 3 to 5 PNGs at least 1000 px wide, cropped to the widget only, one per
example prompt above, with the prompt typed into the portal, not shown in the image.

## Still missing before a real submission

1. A real company: operator name, website, support email, and the terms and privacy
   policy reviewed and naming it.
2. A custom domain for the MCP URL (matching the publisher), instead of `workers.dev`.
3. A square logo and icon.
4. Live-mode Stripe (an activated Stripe account, live keys as secrets, a live webhook
   endpoint) and removing the server's test-mode-only guard, after a security review.
5. The reviewer account created and seeded on production (plan above).
6. Public documentation pages (setup, tools, plans) by the publish date.
7. For ChatGPT: the `chatgpt-listing` deployment, the domain-verification route, the
   demo video and the dashboard's test cases.
8. The submission screenshots (3 to 5, cropped, no prompt in frame).
