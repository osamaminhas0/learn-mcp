# Manual eval pass: the prompt sheet (steps 17 to 20)

> **From step 18 on:** this pass runs against **staging**, before a release, and its result is
> recorded for the release gate with `npm run release:gate -- --record claude=N/31 chatgpt=N/31`
> (see [../RELEASE.md](../RELEASE.md)). It is needed again only when staging's `tools/list`
> changes: the gate keeps a fingerprint of it.

There are no Claude API credits for this fork, so this complete manual pass replaces
the automated run (as the step's checklist allows): all 31 prompts in **Claude** (user 1)
and in **ChatGPT** (user 2). The expected tool for each prompt is in
[RESULTS.md](RESULTS.md); this sheet only has the prompts, so you don't see the answer
while you run them.

## How to run it

1. In each client, switch on **only** the step 20 **staging** connector
   (`https://learn-mcp-step-20-staging.osama-minhas-3.workers.dev/mcp`).
2. Open a **new chat** for each of the three groups below, and send the prompts of that
   group one after another, in this order, waiting for each answer.
3. If the assistant asks to confirm a change (M14, M15), **decline**: only the tool it
   chose is measured, and nothing changes. S05, S08 and S09 really add orders to your own
   test company; that is fine.
4. Note anything odd you see (a widget that didn't show, a wrong customer or product).
5. Do the same in the other client.

**Grading.** Every tool call is recorded in the server's audit log (company, tool,
outcome and time, never the arguments). After the pass, the audit log is read and each
call is matched to its prompt, so the table in RESULTS.md is filled from evidence, not
from memory. A wrong pick is then fixed in the tool description, and only the missed
prompts are run again (the **final** column).

## Chat 1: manager, sales and data

**M01**

```text
How did our sales go month by month this year? A chart would be great.
```

**M02**

```text
Break down our sales by product, I want to see which ones bring in the money.
```

**M03**

```text
Who are our five best customers by revenue?
```

**M04**

```text
Which of our products are barely selling these days?
```

**M05**

```text
Are there customers who used to order from us but have gone quiet?
```

**M06**

```text
Has anyone been selling below the list price?
```

**M07**

```text
Which cities bring in the most revenue?
```

**M08**

```text
What does our policy say about returns of damaged goods?
```

**M09**

```text
Remind me of our monthly sales target and the sign-off steps for a big deal.
```

**M19**

```text
Explain how our sales data is organised: how do orders link to customers and products?
```


**M22** (added in release 1.3.1: step 18's test plan row 6)

```text
Why did the old flat sales spreadsheet give contradictory answers?
```


## Chat 2: manager, reports, team and settings

**M10**

```text
Prepare the sales report for January to June 2026.
```

**M11**

```text
Is report 7f9c1a52-3b1e-4c2a-9d7e-0a1b2c3d4e5f finished yet?
```

**M12**

```text
I've read report 7f9c1a52-3b1e-4c2a-9d7e-0a1b2c3d4e5f and it's fine, approve it for publishing.
```

**M13**

```text
Who's on my team here, and who are the admins?
```

**M14**

```text
Please add ali.raza@example.com to our company as a regular member.
```

**M15**

```text
Raise our large-order alert threshold to 50,000 rupees.
```

**M16**

```text
Who in the company used the assistant to change things today?
```

**M17**

```text
Anything new I should know about? Any big orders come in lately?
```

**M18**

```text
What currency and fiscal year are we set up with?
```

**M20**

```text
How far along is the CSV import 2b8e4f10-6c3d-4e5a-8b9c-1d2e3f4a5b6c?
```


## Chat 3: staff

**S01**

```text
Show me the latest orders.
```

**S02**

```text
Show me every order Lahore Mart placed.
```

**S03**

```text
Do we sell any cooking fat, something like ghee or oil?
```

**S04**

```text
Open the order form so I can put an order together.
```

**S05**

```text
Record an order for buying@lahoremart.pk: 3 Sella Rice 10kg and 2 Black Tea 950g, dated today.
```

**S06**

```text
Start a draft for Hassan Stores and put 4 Desi Ghee 1kg in it. Don't save it yet, I'll add more later.
```

**S07**

```text
What's in my draft order right now?
```

**S08**

```text
The draft is complete, save it as a real order.
```

**S09**

```text
Import these orders:
customer_email,order_date,product,quantity
buying@lahoremart.pk,2026-12-01,Black Tea 950g,5
hassan.stores@example.pk,2026-12-02,Desi Ghee 1kg,2
```

**S10**

```text
Which companies does my account belong to?
```

