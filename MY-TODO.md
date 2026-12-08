# My to-do list (things only I can do)

Claude builds, tests, deploys and commits each step. These are the parts left for me. Updated 2026-12-08 evening. Step-by-step help: `GUIDE-steps-01-09-remaining.md`.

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
- Step 6: both companies seeded (141 orders each). Step 5: Arman's company is NOT seeded yet, because the owner password in `step-05-relational-databases/.dev.vars` is out of date. I put a fresh one there myself (see below), then Claude seeds.

## Steps 1 to 3: DONE (pushed 2026-12-08)
- [x] ChatGPT screenshots and NOTES results for steps 1, 2 and 3.
- [ ] Optional, for the NOTES point: rewrite the three Reflection lines in my own words.
- [ ] Decide whether Claude should move the tags `step-01/02/03-done` to the latest commit. They point at commits made before the ChatGPT screenshots.

## Steps 4 to 6
- [ ] **Step 4:** ChatGPT with OAuth. **Sign in** with `osama.minhas333@gmail.com`, or **Create account** (password of at least 10 characters). Prompts: "Save a note: Karachi Foods wants a price list on Friday", "Show my notes", "Who is in my company?". Save `chatgpt.png`. (Last time this was blocked by `ERR_QUIC_PROTOCOL_ERROR`; see the fix above.)
- [ ] **Step 4 defence video** (milestone, pass or fail): up to 5 minutes, in my own words, uploaded unlisted, with the link in `step-04-auth/NOTES.md`.
- [ ] **Step 5:** ChatGPT, **Sign in** as `osama.minhas333` (the data is already seeded). Prompts: revenue each month, the three best customers with their cities, the Hassan Stores two-cities question. Save `chatgpt.png`.
- [ ] **Step 6:** ChatGPT, **Sign in** as `osama.minhas333`. Prompts: "Show my 3 newest orders", then "Show the next 3", then create an order for `orders@karachifoods.pk` (2 Basmati Rice 5kg, 1 Cooking Oil 5L). Save `chatgpt.png`.
- [ ] Tell Claude when these are done; Claude fills the NOTES lines and commits.
- [ ] Tags `step-04-done` and `step-05-done`, then **Push origin**.

## Step 07 (users ready, screenshots to retake)
Ready: user 1 `osama.minhas333` (shared tier, 141 orders, currency USD) and user 2 `armanbusinesses9` ("Arman Businesses's company", dedicated tier, 141 orders).
- [ ] **Claude (user 1) → `claude.png`:** "List my last 5 orders", then "Create an order for Hassan Stores, 2 bags of Basmati Rice, dated today".
- [ ] **ChatGPT (user 2) → `chatgpt.png`:** "Which companies am I in?", "List my orders from today" (user 1's new order must NOT appear), "What are my company settings?" (PKR, not USD).
- [ ] Replace the old `claude.png`, `claude-2.png` and `chatgpt.png` in the folder. They were taken before the seeding, as the same user.
- [ ] Practice and Reflection (my own), then tell Claude, then tag `step-07-done` and push.

## Step 08 (built, deployed; no users yet)
- [ ] Sign up user 1 in Claude and user 2 in ChatGPT (a different email; clear the cookie or use Incognito). Send Claude both emails and user 2's company name. Claude then runs the seed, `db:make-dedicated` and `embed -- --production`.
- [ ] Screenshots: a cited answer (the 12% discount question) and an abstention (the cricket team question); a bonus shot of the 7% question answered differently for the two companies. The prompts are in `step-08-semantic-search-pgvector/NOTES.md`.
- [ ] **Step 8 defence video** (milestone): `search_sales_policy` end to end, and why search stays inside one company.
- [ ] Check that the `step-08` workflow is green in the **Actions** tab. Then Practice, Reflection, the tag and push.

## Step 09 (built, deployed; no users yet)
- [ ] Sign up on step 9 and send Claude the email (for seeding).
- [ ] Screenshots with a widget in each: the orders table, the sales chart or the order form. If ChatGPT shows text instead of a widget, screenshot that and say so in NOTES.
- [ ] Check that the `step-09` workflow is green. Then Practice, Reflection, the tag and push.

## Later
- `ANTHROPIC_API_KEY` (steps 17 and 18), a custom domain decision (step 18), GitHub Actions secrets (step 18) and Stripe test keys (step 20). Each goes only in `.env` or `.dev.vars`, never in chat.
