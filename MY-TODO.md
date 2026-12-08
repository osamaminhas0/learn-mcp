# My to-do list (things only I can do)

Claude builds, tests, deploys and commits each step. These are the parts left for me.

## For every step
- [ ] Answer the step's practice questions myself (without AI) and write the line `Practice: 1 B, 2 D, ...` in that step's `NOTES.md`, then mark them using the answers.
- [ ] Write the three Reflection lines in that step's `NOTES.md`, in my own words.
- [ ] Connect the step's live `/mcp` URL in Claude and in ChatGPT, try the prompts in `NOTES.md`, and save the screenshots as `claude.png` and `chatgpt.png` in the step folder.
- [ ] In GitHub Desktop: tag the step's commit `step-NN-done`, then **Push origin**.

## Steps 1 to 6 (what is still open)
Claude checked on 2026-12-08: all six servers are live (`/mcp` answers 401 without a token, as it should), and their code, NOTES, practice line and reflection are in place. What is missing:
- [ ] **ChatGPT for steps 1 to 6:** no step has `chatgpt.png` yet. Connect each live URL in ChatGPT (Settings, then Apps & Connectors, then Advanced, turn on Developer mode, then Create, choose OAuth from step 4 on), try the step's prompts, and save `chatgpt.png` in that step folder.
- [ ] **Step 4:** write the ChatGPT result in `step-04-auth/NOTES.md` (it still says TODO).
- [ ] **Step 4 defence video** (milestone, pass or fail): record up to 5 minutes in your own words (not read from a script), upload it unlisted, and replace "Project defence video: TODO" in `step-04-auth/NOTES.md` with the link.
- [ ] **Tags:** once 4 and 5 are complete, tag `step-04-done` and `step-05-done` in GitHub Desktop, then **Push origin**.

## Step 09 (built, deployed, committed by Claude)
- [ ] Connect https://learn-mcp-step-09.osama-minhas333.workers.dev/mcp in Claude and in ChatGPT, sign up, and tell Claude the email so it can seed your company's sales data.
- [ ] Screenshots `claude.png` and `chatgpt.png`, each showing a widget in the chat: the orders table, the sales chart or the order form (prompts in `step-09-generative-ui-mcp-apps/NOTES.md`). If ChatGPT shows text instead of the widget, screenshot that and note it in NOTES.md.
- [ ] **Push origin** so the `step-09` GitHub Actions workflow runs, and check it is green.

## Step 08 (built, deployed, committed by Claude)
- Workers AI token: **not needed**. Claude runs the embed and eval scripts through your existing `wrangler login`. If you already made the token, you can delete it in the Cloudflare dashboard.
- [ ] Connect https://learn-mcp-step-08.osama-minhas333.workers.dev/mcp in Claude and sign up (user 1). Sign up a second email in ChatGPT or a private window (user 2). Tell Claude both emails and user 2's company name: Claude will seed user 1, place user 2 on the enterprise tier and run `npm run embed -- --production`, so both companies have their own policies.
- [ ] Screenshots `claude.png` and `chatgpt.png`: one cited policy answer and one abstention (the prompts are in `step-08-semantic-search-pgvector/NOTES.md`). A bonus shot: the same 7% discount question answered differently for the two companies.
- [ ] **Push origin** in GitHub Desktop once, so the new `step-08` GitHub Actions workflow runs. Then check the run is green under the **Actions** tab of your fork.
- [ ] **Step 8 defence video** (milestone, pass or fail): up to 5 minutes, in your own words. Suggested topics: `search_sales_policy` end to end, and why search stays inside one company (row-level security plus the dedicated database). Add the link to NOTES.md.

## Step 07
- [ ] Connect https://learn-mcp-step-07.osama-minhas333.workers.dev/mcp in Claude and sign up as **user 1**. Tell Claude your email, and Claude will run `npm run db:seed -- <email> --production` so you see data.
- [ ] Sign up as **user 2** with a second email, in ChatGPT or a private window. Their company is named "<name>'s company". Tell Claude the email and that name. Claude will run `npm run db:make-dedicated` to place it on the enterprise tier.
- [ ] Screenshots: user 1 and user 2 each listing their own orders, and user 1 asking for order E-1, which is refused or not found. Take them in Claude (`claude.png`) and ChatGPT (`chatgpt.png`).
