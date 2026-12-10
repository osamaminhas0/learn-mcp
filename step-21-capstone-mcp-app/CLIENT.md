# CLIENT.md: Stockroom Inventory for a small shop

The client file for the capstone: discovery notes, the proposal, the price, the demo feedback and the acceptance tests. The sections marked **(mine)** are written by me after talking to a real shop (or a classmate playing one); Claude prepared the interview questions, the draft proposal and the cost basis.

## 1. Discovery (mine)

**Who:** _shop name (or "a classmate playing a shop"), city, what they sell, how many people work in the stockroom._
**Date and length of the interview:** _date, about 30 minutes._

### Interview questions (prepared by Claude)

1. How do you know today how much of each item you have? Paper, a register, a spreadsheet, memory?
2. When did you last run out of something a customer asked for? What did it cost you?
3. Who decides when to reorder, and how? Who is allowed to spend the money?
4. How do you order from a supplier: phone, WhatsApp, email, a visit? How long until it arrives?
5. What happens when a delivery is late or short? How do you find out, and who follows up?
6. How often do you count the shelves? How long does a count take, and where do the numbers go?
7. How do you learn a supplier's new prices? Have you ever paid an old or wrong price?
8. Do your suppliers have rules (minimum orders, returns, payment days)? Where are they written down? How often do you need to look one up?
9. Who should be able to see stock and costs, and who should not?
10. If an assistant in Claude or ChatGPT could do one thing for you tomorrow, what would it be?

### Notes

- _Today's process:_
- _Biggest pain (in their words):_
- _Who approves spending:_
- _Suppliers and how they order:_
- _What they would pay for:_

## 2. Proposal (draft by Claude, to agree with the client)

**Problem.** Stock is tracked by hand, low items are noticed when a customer asks for them, purchase orders are sent without a record of who approved them, and late deliveries are chased from memory.

**What we build (phase 1, four weeks):**

| Need | What the shop gets |
| --- | --- |
| Know what is in stock and what is low | Ask "what's running low?" in Claude or ChatGPT; a stock table with low items highlighted |
| Reorder without forgetting anything | A reorder form with suggested quantities and the cheapest supplier, turning into a purchase order |
| Only the owner or manager spends money | Staff draft POs; a manager approves; nothing is sent without approval, and a removed or demoted manager's approval is not sent |
| Late deliveries chased automatically | After approval the order is recorded as sent; reminders are recorded each time a delivery runs late, by the number of days the shop chooses |
| Shelf counts and new price lists in one step | Paste or upload a CSV of up to 500 rows; each bad row is reported with its reason |
| Supplier rules at hand | "Can we return damaged cartons?" answered from the supplier's own terms, with the rule number, or "I couldn't find that" |
| Each shop's data stays its own | Every shop is a separate company; tested on every change |

**Out of scope for phase 1:** sending real emails or WhatsApp messages to suppliers (the order is recorded for the shop to send), partial deliveries, point-of-sale integration, accounting and invoices, editing reorder points from chat, more than one warehouse.

**What the shop provides:** a product list with reorder points, supplier names and emails, current prices, supplier terms if written, and one person for an hour a week during the pilot.

**Done when:** the five acceptance tests below pass, run by the shop's own people.

## 3. Price

**Cost basis** (Cloudflare and Neon list prices as of 2026-12; also in NOTES.md):

| | Pilot (1 to 3 shops) | Production (up to about 20 shops) |
| --- | --- | --- |
| Cloudflare (Workers, Queues, Workflows, Durable Objects, KV, D1, Hyperdrive) | $0 | $5 a month |
| Workers AI embeddings | $0 | $0 to $1 a month |
| Neon Postgres | $0 | about $19 a month |
| **Total** | **$0** | **about $25 a month (about $1.25 per shop)** |

**Proposed price:** PKR 15,000 a month per shop for up to five users, plus a one-time setup of PKR 40,000 (loading products, suppliers and terms, training, the acceptance tests). _(mine: the price agreed with the client, and whether they would pay it)_

## 4. Demo feedback (mine)

**Date, who watched, in which client:** _…_

- _What they liked:_
- _What confused them:_
- _What they asked for next:_
- _What I changed after the demo:_

## 5. Acceptance tests

Five tests in the shop's words. The wording below is a draft from the discovery questions; replace it with the client's own words, then mark each one after **they** try it. **(results: mine)**

| # | In the shop's words | How it is checked | Result |
| --- | --- | --- | --- |
| 1 | "When I ask what's running low, it shows me the right items." | Ask in Claude; compare with the shelf | _passed / failed_ |
| 2 | "My staff can make an order, but it only goes to the supplier when I approve it." | Staff creates a PO; staff can't approve; manager approves; status becomes sent | _passed / failed_ |
| 3 | "When the delivery comes, the stock goes up by itself." | Manager confirms the delivery; the stock table shows the new quantity | _passed / failed_ |
| 4 | "I can paste my shelf count and it tells me which lines were wrong." | Paste a count with one unknown SKU; the import shows the bad row and its reason | _passed / failed_ |
| 5 | "It tells me Karachi Grains' return rule, or says it doesn't know." | Ask about returns; the answer cites the rule; an off-topic question gets "couldn't find" | _passed / failed_ |

# CLIENT.md — Stockroom Inventory

## Who and Date
**Interview participant:** Safwan
**Interview date:** 11 December 2026

## Interview
Safwan explained that stock is tracked in a register and supplier orders are placed through WhatsApp. Low-stock items are sometimes noticed late, causing missed sales. The owner approves purchases and follows up on deliveries.

Stock is counted weekly. Supplier prices and return rules are kept in messages, making them difficult to find. The main need is a simple way to check stock and prepare reorders.

## Proposal
The app helps staff check stock, draft purchase orders, record deliveries, import stock counts, and find supplier rules. Managers control approvals.

Accounting, multiple warehouses, and sending real supplier messages are outside the initial scope.

## Price Feedback
I proposed PKR 40,000 for setup and PKR 15,000 per month for support. Safwan wanted to try the app before committing and felt the monthly fee would make sense if it saved time and reduced stock mistakes. The price remains proposed, not agreed.

## Demo Feedback
Safwan liked the stock table and reorder form. He wanted a clearer explanation of order statuses and help with the first CSV import.

The follow-up is to explain the approval process and provide a small CSV example. “Sent” records the order internally; it does not send a real supplier message.

## Acceptance Test Results
**Tester:** Safwan  
**Results:** Reported after testing.

| Test | Result |
| --- | --- |
| Low-stock items match the stock records. | Passed |
| Staff can draft orders; only managers can approve them. | Passed |
| Confirming delivery of a sent order updates stock correctly. | Passed |
| CSV imports identify invalid rows and explain the errors. | Passed |
| Supplier answers cite the relevant rule or say no answer was found. | Passed |