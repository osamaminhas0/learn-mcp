# Step 15 notes: Events

**Live MCP URL:** https://learn-mcp-step-15.osama-minhas-2.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png), [claude-3.png](screenshots/claude-3.png), [claude-4.png](screenshots/claude-4.png), [claude-5.png](screenshots/claude-5.png), [claude-6.png](screenshots/claude-6.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png), [chatgpt-4.png](screenshots/chatgpt-4.png), [chatgpt-5.png](screenshots/chatgpt-5.png), [chatgpt-6.png](screenshots/chatgpt-6.png) |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

Business events on the **MCP Events extension** (`io.modelcontextprotocol/events`, Beta, protocol revision 2026-07-28), with a plain-tool fallback.

- **Two events** (`src/events.ts`), each with a Zod schema for its arguments and its payload:
  - `order.created`: `{ order_ref, order_date, customer_name, total, currency }`. Fires for every new order, whether from `create_order`, `submit_draft` or a bulk import row. One argument: `min_total` (only orders of at least this total).
  - `sales.threshold_reached`: `{ month, total, threshold, currency }`. Fires **once per company per month**, when that month's sales first reach the company's `monthly_sales_target` (the step 10 playbook, which an admin sets with `update_company_playbook`, so the threshold is configurable).
- **Small payloads.** They carry IDs and totals, enough for a model to decide what to do next, and never personal data: no email, phone or address. A client that wants more calls a tool (`list_orders`), which runs as the user.
- **The transactional outbox** (migration `0013_events.sql`). `createOrder` writes the order's events to `event_outbox` in the **same transaction** as the order. A rolled-back order leaves no event (tested). A committed order always has its event, even if the Worker stops before sending anything.
- **The extension's methods** (`src/event-methods.ts`), on the same stateless server as the tools:
  - `events/list`: the two types, `delivery: ["poll", "webhook"]`, and JSON Schemas made from the same Zod schemas.
  - `events/poll`: events after a cursor. `cursor: null` means "start from now". It supports `maxEvents` (with `hasMore`) and `maxAgeMs` (with `truncated`), and returns `nextPollMs` of 30 seconds.
  - `events/subscribe` and `events/unsubscribe`: webhook subscriptions.
- **A queue publisher and a cron relay.**
  - After the commit, the tool sends `{ envelope }` to the `learn-mcp-step-15-events` queue, so a slow webhook never blocks `create_order`.
  - The consumer publishes the company's unpublished events.
  - A cron trigger runs every six hours (every minute until 2026-12-12, see the Neon compute hours fix) as the service identity `service:event-relay`. It publishes anything the publisher never got to, so a failed send after the commit never loses an event.
  - `event_publications` records what is done. Like every table since step 12 it is append-only: no UPDATE, no DELETE.
- **Subscriptions in each user's `UserState` Durable Object** (step 11). The object keeps the URL, the secret, the expiry, the delivery status, the last 200 event IDs it delivered, and the last threshold month sent.
- **`list_recent_events`**: the fallback tool for clients without the extension.
  - It returns the newest events, each with a suggested next step (`generate_sales_report` for a reached target, `list_orders` for a new order).
  - It is read-only and runs as the caller.
- **`npm run db:seed-event-target`**: sets a company's target just above this month's sales, so one ordinary order crosses it (for the screenshots).

## How an event travels

```
create_order ──► one transaction: INSERT order + INSERT event_outbox ──► COMMIT
                                                                          │
           EVENTS queue  ◄── publishAfterCommit({orgId, userId, requestId})
                │                       (if this send fails: the relay picks it up)
                ▼
  consumer: unpublished events of that company (forTenant, RLS)
     for each CURRENT member (D1, right now) ─► their UserState: subscriptions that
     want this event and haven't had it ─► signed POST ─► recordDelivery
     all done (or given up) ─► INSERT event_publications
                ▲
  cron, every 6 hours, "service:event-relay": the same, for events over 30 s old
```

## Delivery modes and client support (as of 2026-12-09)

- **Poll** (`events/poll`): supported, and the simplest fit for a stateless server, because each request is self-contained.
- **Webhook** (`events/subscribe`): supported, with these protections:
  - The URL must use **https on port 443** and a public DNS name: no IP literal (IPv4, IPv6 or hex), no `localhost`, `.local`, `.internal` or single-label name, no credentials, and not this server.
  - The server checks the URL itself rather than trusting the platform to block internal addresses.
  - A **verification handshake** comes first: a signed `{"type":"verification","challenge":<nonce>}` that the endpoint must echo. Until then, no event goes to that URL.
  - A redirect is never followed (`redirect: "manual"`), so an allowed host can't bounce the signed POST to an internal address (tested with a 302 to `169.254.169.254`).
  - Every POST is signed the **Standard Webhooks** way: `webhook-id`, `webhook-timestamp`, and `webhook-signature: v1,<HMAC-SHA256 of id.timestamp.body>` keyed by the subscriber's `whsec_` secret. `X-MCP-Subscription-Id` names the subscription.
  - The `webhook-id` is the same on every retry of a (subscription, event) pair, so a receiver can drop copies.
  - Failures:
    - A 5xx or a timeout makes the queue retry.
    - A 410 ends the subscription.
    - Any other 4xx or 3xx switches it off.
    - 15 minutes of failing also switches it off.
  - A subscription lasts 1 hour by default and at most 7 days; the client renews it before `refreshBefore`.
- **Push** (`events/stream`): **not offered**, and it answers `-32601 Method not found` (tested). Push needs one long-lived SSE response per subscriber, held open with heartbeats. This server is stateless by design (book lesson 17.4): every request builds a fresh server and keeps nothing. A client that can't take webhooks polls instead.
- **Claude (claude.ai, Claude Desktop):**
  - The step README says the client support matrix (https://modelcontextprotocol.io/extensions/client-matrix) "lists no Events support in Claude yet".
  - When I checked it, Claude's cells are icons I couldn't read as text, and I found no Anthropic announcement of Events support, so I record **no Events support in Claude**.
  - Claude therefore uses the fallback: `list_recent_events` (and the rest of the server works as before).
- **ChatGPT:**
  - The matrix lists **"Webhook"** for ChatGPT's Events support (OpenAI's page: developers.openai.com/plugins/build/mcp-events). So ChatGPT subscribes with `events/subscribe` and receives signed POSTs on its own endpoint.
  - ChatGPT manages that subscription itself and doesn't show it in the chat, so the screenshot shows `list_recent_events` and the order that caused the event.

## Where subscriptions live: the trade-off

I keep subscriptions **per user, in their `UserState` object**, not in one object per company.

- **For:**
  - A subscription belongs to exactly one person in one company and is named from the verified token, so it can't leak sideways.
  - Removing a user needs no clean-up: fan-out asks only the company's *current* members (D1, at delivery time), so a removed member's object is simply never asked again (tested).
  - One busy user's subscriptions don't slow anyone else's object.
- **Against:**
  - A company-wide event such as `sales.threshold_reached` must find every subscribed user, so fan-out asks each member's object in turn: one call per member per event.
  - A per-company object (`org:<orgId>`) would hold every member's subscriptions in one place and fan out in one call, but it would be a single hot spot holding everyone's webhook secrets, and it would need its own clean-up when a member leaves.
- **Verdict:** at Stockroom's size (a few to a few dozen members per company) the per-user design is simpler and safer. If companies grew to hundreds of members, I would add a per-company index of *who* has subscriptions (user IDs only, no secrets) to skip the members who have none.

## Duplicates and ordering

- **Event IDs are deterministic:** `evt_order_<order_ref>` and `evt_threshold_<YYYY-MM>`.
  - The outbox is unique on (company, event ID), so the threshold event can be written at most once per month, even when two orders cross the line at the same moment (`ON CONFLICT DO NOTHING`).
- **A subscription remembers the event IDs it received.** A queue redelivery, or the relay racing the publisher, sends nothing the second time (tested: the same event fanned out three times, two of them at once, reaches the receiver once).
- **The poll cursor and late commits.**
  - The poll cursor is the outbox position (`seq`). Postgres assigns `seq` at INSERT but readers see the row only at COMMIT, so a slow transaction can commit an older `seq` after a newer one was already read.
  - So a poll returns everything after the cursor, but moves the cursor only past events older than 15 seconds. A fresh event can come back once more on the next poll (the extension allows at-least-once delivery, and clients drop copies by `eventId`), and none is skipped (tested).

## From an event to a task or a widget (example flow)

1. A manager creates an order that takes December over the target. The order's transaction writes `order.created` and `sales.threshold_reached` (month `2026-12`).
2. In Claude: "Did anything happen in my business recently?" → `list_recent_events` shows both events. The threshold event's next step is `generate_sales_report {from_month: "2026-12", to_month: "2026-12"}`.
3. "Build that month's report." → the model calls `generate_sales_report`, which runs as a **task** (step 14) and shows the **TaskStatus widget**. The order's next step, `list_orders` for that day, shows the **orders table widget**.
4. A client with webhooks (ChatGPT) does the same without being asked: the event arrives at its endpoint, and its agent can start the report task.

## Tenant isolation

- Events and publications are rows with `org_id` in every key, under forced row-level security, and the connector can only SELECT and INSERT.
- No method or tool takes a company or user. A poll reads the caller's company only, and a cursor copied from another company still reads only the caller's events (tested).
- Subscriptions live in the caller's own `UserState` object. The subscription ID hashes company, user, URL, event and arguments, so the same URL in two companies is two subscriptions (tested).
- Delivery asks only the company's current members (tested with a removed member). Every queue message carries the tenant envelope, and the relay runs as `service:event-relay`.
- **The cross-company test:** company B subscribes a webhook and polls. After both companies create orders, B's webhook and B's poll get B's order and never A's, nor the demo company's, and B's `list_recent_events` never shows A's.
- The data matrix also checks `list_recent_events`, and adds every demo event ID and customer name to the leak markers.

## Tests (236 passing when built; 257 after the 2026-12-10 audit fixes; 258 after the 2026-12-12 KV fix)
`test/events.test.ts` has 25 tests:

- **The extension's surface:**
  - the capability and `events/list`, with no email, phone or address field in either payload;
  - push answers `-32601`;
  - an unknown event is `-32023`;
  - bad arguments and a forged cursor are `-32602`.
- **The outbox:**
  - `create_order` writes `order.created` in the same transaction, with a small payload and `caused_by`;
  - a failed order writes nothing;
  - the threshold fires once when February reaches 350 PKR, and not again on the next order;
  - no event fires below the target.
- **Polling and the fallback:**
  - a null cursor starts from now, and later events come back in order;
  - `min_total` filters;
  - a fresh event comes back again rather than being skipped;
  - `maxEvents` pages with `hasMore`, and `maxAgeMs` sets `truncated`;
  - `list_recent_events` suggests `generate_sales_report` for a reached target and `list_orders` for an order.
- **Webhooks**, against a stand-in receiver (outgoing fetches to `*.receiver.example.net`):
  - 15 bad URLs refused, and a bad secret and a non-webhook mode refused;
  - a failed verification stores nothing;
  - a real order goes through the **real queue** to the receiver, signed correctly, and its publication is recorded;
  - a duplicate is ignored;
  - `min_total` narrows deliveries;
  - a removed member gets nothing more;
  - a 500: not published, the message retries, then the relay delivers it as `relay`;
  - a redirect is not followed, and a 410 ends the subscription;
  - unsubscribe, then `-32023`.
- **Tenant isolation:** the three tests above.

Fixed along the way: the poll first sorted by the text alias of `seq` (so `10` came before `9`), which the ordering test caught. The step 12 import race test now takes about 7 seconds, because each row also writes its event, so its timeout went up. CI is in `.github/workflows/step-15.yml`.

## Resources

Steps 14 to 16 run on a **second Cloudflare account** (subdomain `osama-minhas-2`), because the first account's free-plan D1 and Hyperdrive limits are used by steps 1 to 13, which must stay live until graded.

| Resource | Name |
| --- | --- |
| Worker | `learn-mcp-step-15` (account 2) |
| Queues | `learn-mcp-step-15-order-imports`, `-order-imports-dlq`, **`learn-mcp-step-15-events`**, **`-events-dlq`** |
| Cron trigger | `0 */6 * * *` (the outbox relay) |
| Workflow | `learn-mcp-step-15-sales-report` |
| D1 (sign-in) | `learn-mcp-step-15-auth` |
| KV | `learn-mcp-step-15-tenant` |
| Neon and Hyperdrive | **shared with step 14**: branch `step-14` in `learn-mcp` and in `stockroom-enterprise`, and Hyperdrive configs `learn-mcp-step-14` and `learn-mcp-step-14-enterprise` (caching off) |

**Why Neon and Hyperdrive are shared:**

- Neon's free plan is out of branches: the enterprise project has 10 of 10.
- A new Hyperdrive config would need the connector password, and rotating it on the `step-14` branches would break step 14.
- Sharing is safe for three reasons:
  - migrations only ever add (0013 adds two tables step 14 never reads);
  - company IDs come from each step's own D1, so the steps' companies never overlap;
  - every query is scoped by company.
- Migration 0013 is applied to both `step-14` branches.
- Everything else (D1, KV, queues, Workflow, Worker, auth secret) is step 15's own.

## Trying it in Claude and ChatGPT

**Seeded data:**

- After seeding, each company has the 141 sample orders. December 2026 has 13 orders worth 305,140 PKR so far.
- `db:seed-event-target` sets the monthly target to **330,000 PKR**, so any December order of 24,860 PKR or more crosses it.
- 7 × Sella Rice 10kg (4,100 each) = **28,700 PKR**.

**Steps:**

1. "Create an order for Hassan Stores (hassan.stores@example.pk): 7 Sella Rice 10kg." The order total is 28,700 PKR. It writes `order.created`, and December's total reaches 333,840 PKR, which crosses the target and writes `sales.threshold_reached` for 2026-12.
2. "Did anything happen in my business recently? Show my recent events." `list_recent_events` shows the threshold event (month 2026-12, total 333,840, target 330,000) and the new order.
3. "The monthly target was reached. Build the sales report for that month." `generate_sales_report` for 2026-12 runs as a task with the status card.

The order total and the December total above assume nothing else was ordered in December first. If something was, the threshold event comes earlier, and the totals are higher.

## Users and data

- User 1 `<claude-user-email>`: shared tier, used in Claude. Seeded 2026-12-09 (141 orders, policies embedded).
- User 2 `<chatgpt-user-email>`, "Arman Businesses's company": dedicated tier, used in ChatGPT. Seeded 2026-12-09 (141 orders on the dedicated database, policies embedded).

Seeding, after both have signed up. Run in `step-15-events` with `../.env.account2` loaded:

1. `npm run db:seed -- <claude-user-email> --production`
2. `npm run db:make-dedicated -- <chatgpt-user-email> "Arman Businesses's company" --production`
3. `npm run embed -- --production`
4. `npm run db:seed-event-target -- <claude-user-email> --production`
5. `npm run db:seed-event-target -- <chatgpt-user-email> --production`

## Results

- **Claude** (user 1, shared tier), `claude.png` to `claude-6.png`: `create_order` on step 15 placed `SO-20261209-NBPZRJ` for Hassan Stores (7 × Sella Rice 10kg at 4,100 = 28,700 PKR). `list_recent_events` (step 15) then showed both events, received at 2:12 PM: **sales.threshold_reached** (December at 333,840 PKR, past the 330,000 target, "the Hassan Stores order is what took you over") and **order.created** for `SO-20261209-NBPZRJ`. Asked to build the report for that month, Claude ran `generate_sales_report` for 2026-12 (report `2d594145-c387-46c5-adbe-6d2e0f95e746`). The TaskStatus card showed it finished, waiting for approval: 333,840 PKR from 14 orders (206 units). The shared database's outbox holds both events for this company at 09:12:07 UTC. (The step 9 connector was also switched on in that chat, so Claude called step 9's `list_my_companies` and `find_products` too. It placed the order only through step 15, and the events and report are step 15's alone.)
- **ChatGPT** (user 2, Arman, dedicated tier), `chatgpt.png` to `chatgpt-5.png`, every answer through the step 15 tools: ChatGPT checked the events before placing the order, so the first `list_recent_events` correctly showed 0. After the user confirmed, `create_order` saved `SO-20261209-QCGPX7` (7 × Sella Rice 10kg = 28,700 PKR). Then "Show my recent events" (`chatgpt-5.png`) showed Arman's own 2 events: **Monthly sales target reached** (December 2026, 333,840 PKR against 330,000, 3,840 above) and **New order created** `SO-20261209-QCGPX7`. The dedicated database's outbox holds both at 09:14:40 UTC.
- **Tenant isolation:** each client saw only its own company's order and events, never the other's. The two companies' events are in different databases (shared and dedicated) under their own org IDs. The cross-tenant event and subscription tests are listed above.

## Defence video

- **Defence video** (up to five minutes): [https://youtu.be/fk1QVRLWlpo](https://youtu.be/fk1QVRLWlpo) (unlisted)

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 258 tests in the Workers runtime, including the cross-tenant suite
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-15-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8801/mcp (widgets and skills are rebuilt first)

set -a; . ../.env.account2; set +a              # this fork's Cloudflare account 2 (token never committed)
npm run db:migrate:all -- --production          # Neon migrations on every tenant database, as the owner role
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run db:seed-event-target -- <email> --production# makes the step 15 threshold event easy to trigger
npm run deploy                                  # learn-mcp-step-15 on Cloudflare
```

This fork keeps no Neon dev branches from step 10 on (Neon's free plan allows 10 branches), so local work runs against the Docker test database through `npm test`; `npm run dev` needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env` pointed at a branch you can write to.

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Import batches can't be lost (B).** The producer and the queue consumer now share one limit (500 characters per field, 20 columns). A bad row fails alone with a clear reason, and a batch the consumer can't read marks its rows failed instead of being dropped, so an import never stays "running" forever. Tests: `imports.test.ts` (501-character field, 30 columns, unreadable batch).
- **Authority at run time (C).** Membership is re-checked before each imported row and before each webhook send, so a user removed mid-run has the rest refused; a demoted member can still import, since members may create orders. Tests: `imports.test.ts` and `events.test.ts`.
- **`submit_draft` can't create two orders (D).** The order reference is fixed in the draft before the database commit, so a retry after a crash between the commit and the Durable Object cleanup returns the same order. Tests: `user-state.test.ts` (crash after the commit, concurrent retries, a changed draft).
- **Cancellation is the database's decision (E).** Save and cancel take the same advisory lock, so a report is never both cancelled and saved; a cancelled run reads and saves nothing more, and a failed Workflow `terminate()` is logged instead of ignored. Tests: `tasks.test.ts` (4 race cases).
- **Reports total customers by ID (F).** Two customers with the same name stay separate, and a renamed customer is counted once. Tests: `reports.test.ts`.
- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, and **257 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## KV limit fix (2026-12-12)

On 2026-12-12 Claude signed in to this server but could not finish connecting. The sign-in itself worked (D1 shows a token issued on every try), but every `/mcp` request after it failed with a 500. The Worker's logs gave the cause: `KV put() limit exceeded for the day.`

- **Why the limit ran out.** The free plan allows 1,000 KV writes a day for the whole account. The event relay ran every minute and read each company's placement, which was cached for only 60 seconds, so almost every run wrote to KV again. Steps 15 to 19 do this on the same account, so the limit was gone within hours of midnight UTC.
- **Why that broke the server.** The failed cache write threw, although the answer had already been read from the database.
- **The fix,** the same as step 18's: KV writes are best effort (`src/cache.ts`), so a failed write is logged without the company ID and the request goes on. The placement is now cached for five minutes, so the relay writes about a fifth as often.
- **If the limit runs out again,** the server reads the placement from the database on a cache miss, which is slower but correct. The relay, which used up the writes, now runs every six hours instead of every minute (next section).
- **Test:** `cache.test.ts` makes every KV write fail. Before the fix it failed with the same error as the live server; now the tools answer from the database.
- **Live:** deployed on 2026-12-12 (version `c53cca79`). Claude then connected: `server/discover`, `tools/list`, `resources/list` and `skills/list` answered 200.

## Neon compute hours fix (2026-12-12)

A check of every live step before tagging asked Neon how long each database had been awake (`pg_postmaster_start_time()`). The databases behind steps 14 to 20 had been up for 18 to 70 hours without a break; those of the other steps were asleep until the check woke them.

- **Why.** The event relay ran every minute and reads Neon for every company. A Neon database goes to sleep after five idle minutes, so it never did.
- **Why it matters.** Neon's free plan gives each project [100 compute hours a month](https://neon.com/docs/introduction/plans) and suspends the project's databases when they run out. One database awake all day at the smallest size uses 6 of them. Steps 17 to 20 share a project with four such databases, so it would have stopped after about four days.
- **The fix.** The relay runs every six hours (`triggers` in `wrangler.jsonc`). Only the schedule changed, not the code. Orders and reports still announce their events at once through the queue; the relay only re-sends an event whose queue message was lost, which can now take up to six hours instead of a minute. On a paid plan it should go back to every minute.
- **Live:** set on 2026-12-12 (19:05 UTC) with `wrangler triggers deploy`, which changes the schedule without a new Worker version, and read back from Cloudflare. Twelve minutes later this step's databases had gone to sleep, for the first time since they were in use.

## Practice

1 B, 2 A, 3 D, 4 C, 5 B, 6 A, 7 D, 8 C, 9 B, 10 D

## Reflection

- What I learned: I learned that normal event delivery and recovery from a lost queue message are different paths, with different timing and running costs.
- What was hard and how I got past it: The one-minute recovery relay kept Neon awake. Moving it to every six hours lets the database sleep while normal events still use the queue immediately. The trade-off is that a lost queue message can now take up to six hours to recover.
- What I will learn next on my own: I want to measure event-delivery delay and choose a recovery interval that fits a real client's needs and budget.
