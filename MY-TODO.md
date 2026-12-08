# My to-do list (things only I can do)

Claude builds, tests, deploys and commits each step. These are the parts left for me. Updated 2026-12-09. Step-by-step help: `GUIDE-steps-01-09-remaining.md`.

## For every step
- [ ] Answer the step's practice questions myself (without AI) and write the line `Practice: 1 B, 2 D, ...` in that step's `NOTES.md`, then mark them using the answers.
- [ ] Write the three Reflection lines in that step's `NOTES.md`, in my own words.
- [ ] Connect the step's live `/mcp` URL in Claude and in ChatGPT, try the prompts in `NOTES.md`, and save the screenshots as `claude.png` and `chatgpt.png` in the step folder. **Use a new chat for each step, with only that step's connector selected.**
- [ ] In GitHub Desktop: tag the step's commit `step-NN-done`, then **Push origin**.

## How to connect ChatGPT (what worked)
- Use **chatgpt.com → Plugins → Add → custom MCP server**. Don't use the desktop app's Settings → Plugins → MCPs, which has no OAuth.
- Connection: **Server URL**, then `https://learn-mcp-step-NN.osama-minhas333.workers.dev/mcp`. Authentication: **none** for steps 1 to 3, **OAuth** from step 4.
- If the wrong Stockroom account signs in automatically: open `chrome://settings/content/all`, search `osama-minhas333`, delete that step's site data, then reconnect. An Incognito window also works.
- `ERR_QUIC_PROTOCOL_ERROR`: reload. If it stays, open `chrome://flags/#enable-quic`, set it to **Disabled** and **Relaunch**. Otherwise turn off the antivirus web shield or VPN.

## Emails for the sign-in steps (decided 2026-12-08)
- **Claude:** `osama.minhas333@gmail.com`. **ChatGPT:** `armanbusinesses9@gmail.com` ("Arman Businesses's company"). Use these on every step from step 4. Claude seeds both companies.
- Steps 5 and 6: both companies seeded (141 orders each). Step 5 now works in ChatGPT for Arman.

## Steps 1 to 3: DONE (pushed 2026-12-08)
- [x] ChatGPT screenshots and NOTES results for steps 1, 2 and 3.
- [ ] Optional, for the NOTES point: rewrite the three Reflection lines in my own words.
- [ ] Decide whether Claude should move the tags `step-01/02/03-done` to the latest commit. They point at commits made before the ChatGPT screenshots.

## Steps 4 to 9: DONE except the videos (as of 2026-12-09)
- [x] Screenshots, NOTES results, Practice and Reflection for steps 4 to 9. Tags exist for 05 to 09.
- [ ] Tag `step-04-done` (it is missing), then **Push origin**.
- [ ] A stray tag `step-08-donee` (typo) exists. Delete it in GitHub Desktop if it was pushed by mistake.
- [ ] **Defence videos, recorded at the end** (milestones, pass or fail): step 4 (one tool end to end and one tenant-isolation decision) and step 8 (`search_sales_policy` end to end, and why search stays inside one company). Each is up to 5 minutes, in my own words, uploaded unlisted, with its link in that step's `NOTES.md`.

## Steps 10 to 12 (built, tested, deployed and committed 2026-12-08)
**Seeded 2026-12-09:** all three steps have both users (user 1 shared, user 2 dedicated), with policies embedded. Screenshots can start.
**First, on each of steps 10, 11 and 12:** connect the step in Claude and **Create account** with `osama.minhas333@gmail.com`, then connect it in ChatGPT and **Create account** with `armanbusinesses9@gmail.com`. Then tell Claude "step 10/11/12 signed up". Claude seeds both companies (user 2 on the dedicated tier) and embeds the policies. Only then take the screenshots. Use a new chat for each step, with only that step's connector on.

**Step 10, Skills over MCP** (`https://learn-mcp-step-10.osama-minhas333.workers.dev/mcp`)
- [ ] **Claude (user 1) → `claude.png`:** first "Set our playbook: monthly target 1,500,000; product terms: Cooking oil sells only in cartons of 12; sign-off: orders over 500,000 need the sales manager's OK." Then "Prepare our monthly sales review for November 2026." Approve the skills if Claude asks. In the screenshot, the skill being loaded (`monthly-sales-review` or `company-playbook`) and the tool calls should show.
- [ ] **ChatGPT (user 2) → `chatgpt.png`:** "What is our sales playbook?" It must say Arman's company has no playbook set yet (or show Arman's own one), and **never** user 1's 1,500,000 target. ChatGPT may not support skills yet; if it answers through the `get_company_playbook` tool, that is fine, so say so in NOTES.
- [ ] **Step 10 defence video** (milestone, pass or fail): pending, to record at the end with the step 4 and 8 videos.

**Step 11, Durable Objects** (`https://learn-mcp-step-11.osama-minhas333.workers.dev/mcp`)
- [ ] **Claude (user 1) → `claude.png`:** "Start a draft order for Hassan Stores and add 3 Basmati Rice 5kg", then "Also add 2 Cooking Oil 5L", then "What's in my draft?", then "Submit the draft." The order reference should show.
- [ ] **ChatGPT (user 2) → `chatgpt.png`:** "What's in my draft?" It should say the draft is empty, because user 1's draft belongs only to user 1. Then "Add 1 Basmati Rice 5kg to my draft 25 times, one call each" until "Rate limit reached ... Wait N seconds" appears. If ChatGPT stops early, the empty-draft answer is enough.

**Step 12, Queues** (`https://learn-mcp-step-12.osama-minhas333.workers.dev/mcp`)
- [ ] **Claude (user 1) → `claude.png`:** open `step-12-queues/sample-orders.csv`, copy all of it, paste it and say "Import these orders in the background." Wait 10 seconds, then "What's the status of that import?" It should show 8 done and 5 failed, with the reasons.
- [ ] **ChatGPT (user 2) → `chatgpt.png`:** paste the same CSV and import it, then ask for the status. User 2's import is separate and also gives 8 done and 5 failed. Then "Show my latest orders".
- [ ] Optional: a screenshot of the Cloudflare dashboard, **Storage & Databases → Queues → learn-mcp-step-12-order-imports**, saved as `queue.png`.

**For all three:** Practice and Reflection in my own words in each `NOTES.md`, then tell Claude to fill the Results lines, then tags `step-10-done`, `step-11-done`, `step-12-done` and **Push origin**.

## Retakes needed (checked 2026-12-09)
- [x] **Step 11, Claude** (done 2026-12-09, SO-20261208-FWS7BN): in the same chat (the draft lasts 24 hours), send: "It's for Hassan Stores. Set the customer, show me the draft, then submit it." Save the order reference as `claude-5.png`. This works now because `add_to_draft` accepts the name.
- [x] **Step 12, ChatGPT** (done 2026-12-09, 8 imported and 5 failed): in a new chat with only step 12 on, paste the full "Import these orders in the background." prompt with the CSV. Wait 10 seconds, then "What's the status of that import?" Save as `chatgpt-4.png` (and `chatgpt-5.png` if needed). The old screenshots never imported anything.

## Later
- `ANTHROPIC_API_KEY` (steps 17 and 18), a custom domain decision (step 18), GitHub Actions secrets (step 18) and Stripe test keys (step 20). Each goes only in `.env` or `.dev.vars`, never in chat.
