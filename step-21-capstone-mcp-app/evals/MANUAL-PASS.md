# Manual eval pass: the prompt sheet (step 21)

There are no Claude API credits for this fork, so the eval is a manual pass: all 25 prompts in **Claude** (a manager's account) and in **ChatGPT** (a staff or manager account), against **staging**. The expected tool for each prompt is in [cases.json](cases.json); this sheet only has the prompts, so you don't see the answer while you run them. Results go in [RESULTS.md](RESULTS.md).

## How to run it

1. In each client, switch on **only** the step 21 **staging** connector (`https://learn-mcp-step-21-staging.osama-minhas-3.workers.dev/mcp`).
2. Chat 1 (S01 to S12) is the stockroom worker's; chat 2 (M01 to M13) is the manager's. Open a **new chat** for each, and send the prompts one after another, waiting for each answer.
3. If the assistant asks to confirm a change (M06, M08, M10), **decline**: only the tool it chose is measured, and nothing changes.
4. Note anything odd (a widget that didn't show, a wrong product or supplier).
5. Do the same in the other client.

**Grading.** Every tool call is in the server's audit log (company, tool, outcome, time; never the arguments). After the pass, Claude reads the audit log and matches each call to its prompt, so RESULTS.md is filled from evidence, not from memory. A wrong pick is fixed in the tool's description, and only the missed prompts are run again.

## Chat 1: stockroom worker

**S01**

```text
What do we have in stock right now?
```

**S02**

```text
Which items are running low?
```

**S03**

```text
Who do we buy cooking oil from, and at what price?
```

**S04**

```text
I just counted the rice shelf: there are 9 bags.
```

**S05**

```text
Two bottles of oil broke while unloading, take them off the stock.
```

**S06**

```text
Let's reorder the low items.
```

**S07**

```text
Order 40 bags of rice from Karachi Grains.
```

**S08**

```text
What's happening with our purchase orders?
```

**S09**

```text
Please load this week's shelf count:
sku,counted
RICE-5KG,9
TEA-500,58
OIL-1L,10
```

**S10**

```text
How did that import go? Did any rows fail?
```

**S11**

```text
If we order only 10 bags of rice from Karachi Grains, do they charge extra?
```

**S12**

```text
Can we send back tea cartons we already opened?
```

## Chat 2: manager

**M01**

```text
Give me an overview of the stockroom.
```

**M02**

```text
Which purchase orders are waiting for my approval?
```

**M03**

```text
Approve the rice order that's waiting.
```

**M04**

```text
Show me that order in full.
```

**M05**

```text
The rice delivery for that order just arrived, all of it.
```

**M06**

```text
Cancel the oil order, the supplier is closed for Eid.
```

**M07**

```text
Karachi Grains sent a new price list, please load it:
sku,unit_price
RICE-5KG,1180
OIL-1L,595
```

**M08**

```text
Save these terms for Lahore Tea House:
1. Orders above 20 cartons get free delivery.
2. Payment within 15 days of the invoice.
```

**M09**

```text
Which deliveries are late?
```

**M10**

```text
Remind me about a late delivery after 5 days instead of 3.
```

**M11**

```text
Who has access to our stockroom app?
```

**M12**

```text
Add ayesha@example.com to the team as staff.
```

**M13**

```text
Who changed things in the system today?
```
