# 2026-12-09: Steps 13 to 16 seeded, screenshots checked, tagged and pushed

## What was done

- **Seeding.** After the user signed up on steps 13 to 16 I ran each step's seeding block. User 1 (`osama.minhas333`, shared tier) got 141 orders and embedded policies on all four steps. Step 15 also got its event target and step 16 the injection order. User 2 (`armanbusinesses9`, Arman) **had not actually signed up** on any of the four. D1 held only user 1, so `db:make-dedicated` failed with "not in a company named ...". The user re-did the ChatGPT sign-up. Then Arman went to the dedicated tier on all four (141 orders on the dedicated database), with policies embedded, the step 15 target (330,000 PKR) and the step 16 injection order.
- **Screenshots checked, Results written, committed, tagged, pushed:**
  - step 13: `136365a`, tag `step-13-done`
  - step 14: `9559b27`, tag `step-14-done`
  - step 15: `20e1ff6`, tag `step-15-done`
  - step 16: `6ccf29a`, tag `step-16-done`

  main is in sync with origin.
- **The user's Practice and Reflection** for steps 13 to 16 were already in the NOTES files (the user wrote them). They went into commit `bc885b6` unchanged. I amended that local, unpushed commit's message so it says the answers are the user's own.

## Decisions and why

- **Check a client's claim in the database before writing Results.** Step 13 ChatGPT's last screenshot stopped at "publishing" (14 of 15). `report_decisions` showed `published` at 08:04:47 UTC, so no retake was needed, and NOTES says so plainly. Step 14's cancel was confirmed in `report_cancellations`, and step 15's events in `event_outbox`. Step 16's members (D1) and `audit_log` were checked too. This is cheap and turns "the screenshot looks right" into evidence.
- **Ask for a retake only when the evidence is not on screen.** Step 15 ChatGPT ran both prompts in one turn, so it listed events *before* placing the order and showed 0. The events existed in the database, but the checklist is judged from screenshots. So I asked for one more prompt in the same chat ("Show my recent events.") and told the user **not** to place a new order, because the target was already crossed and a second order would not raise `sales.threshold_reached` again.
- **Step 16's wrong-token proof came from a run I did, not a screenshot.** The checklist asks for a refused request: wrong token **or** another user's data. ChatGPT's "orders of osama's company" screenshot already covers it. I still ran the `curl.exe` 401 myself and wrote the response in NOTES as extra evidence, rather than asking the user for `refused.png`.
- **Temporary query scripts go in the step's `scripts/` folder and are deleted afterwards.** A script in the scratchpad can't import `pg` (no `node_modules` there). Each `_tmp-q*.ts` was removed right after it ran and never committed.
- **Tags: I set them myself this session,** because the user asked in plain words ("tag daal k push kr do"). The standing rule still holds: tag only when asked.

## What went wrong or was noticed

- **ChatGPT sign-up silently didn't happen.** The user believed they had signed up as Arman. Always check D1 (`SELECT email FROM user`) before seeding, not just trust "signed up".
- **The Neon connection is flaky on the first call after idle** ("TLS socket disconnected", "Authentication timed out"). Rerunning each step's commands one at a time worked. Order matters for step 15: `db:seed-event-target` run before `db:seed` sets a target from 0 sales (it set 20,000). Rerun it after seeding; it computed 330,000 from 305,140.
- **The step 9 connector was switched on** in the Claude chats for steps 15 and 16. Claude called step 9's `list_my_companies`/`find_products` alongside step 15. Orders, events and the injection test all went through the right step, and NOTES records this. Tell the user again: one connector per chat.
- **The step 16 Claude prompt included the injection text** (the user copied my description of it into the prompt). Claude still did nothing harmful, so the test stands.

## Unfinished

- Step 15 defence video (milestone), together with the step 4, 8 and 10 videos, at the end.
- The submission form: update it with last step 16 and its URL.
- Roll the account 2 Cloudflare API token once steps 14 to 16 are graded.
- Stray tags `step-08-donee` (also on origin) and `step-11-done,` (local only).

## Next session starts at

Step 17 (testing and observability). First settle the resource plan with the user: account 2 has free D1 and Hyperdrive, but the Neon enterprise project is at 10 of 10 branches (share `step-14` again, or delete an old graded branch only with the user's OK). Also get `ANTHROPIC_API_KEY` into `.env` (never chat) for the eval script. Then copy step 16 by "Copying a step" in `AGENTS.md`.
