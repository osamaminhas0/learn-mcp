# My to-do list (things only I can do)

Claude builds, tests, deploys and commits each step (and tags and pushes when I ask). These are the parts left for me. Updated 2026-12-09, at the handoff after steps 1 to 16. **Changing Claude account? Read `HANDOFF.md` first.** Step-by-step help: `GUIDE-steps-01-09-remaining.md`.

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
- [x] Tag `step-04-done`: it exists and is pushed (checked 2026-12-09).
- [ ] A stray tag `step-08-donee` (typo) exists. Delete it in GitHub Desktop if it was pushed by mistake.
- [ ] **Defence videos, recorded at the end** (milestones, pass or fail): step 4 (one tool end to end and one tenant-isolation decision) and step 8 (`search_sales_policy` end to end, and why search stays inside one company). Each is up to 5 minutes, in my own words, uploaded unlisted, with its link in that step's `NOTES.md`.

## Steps 10 to 16: DONE except the step 10 and 15 videos (tagged and pushed 2026-12-09)
- [x] Both users seeded, screenshots checked against the database, Results in each `NOTES.md`, Practice and Reflection, tags `step-10-done` to `step-16-done` pushed.
- [ ] **Defence videos, recorded at the end** (milestones, pass or fail): step 10 (a skill end to end, and why per-company skills stay private) and step 15 (an event end to end, and why events never cross companies). Same rules as steps 4 and 8.
- **Next time (lesson from steps 15 and 16):** in each chat switch on **only that step's connector**. The step 9 connector was also on, so Claude called its tools too.
- **Next time:** after "Create account" in ChatGPT, check that the sign-in really finished. On 2026-12-09 Arman's sign-up on steps 13 to 16 had not happened the first time.

## Do now
- [ ] **Update the submission form** (https://forms.gle/u1m8F7UjDJxk3J9M6): last step **16**, live URL `https://learn-mcp-step-16.osama-minhas-2.workers.dev/mcp`.
- [ ] **Security:** the Cloudflare API token for the second account was shared with Claude. When steps 14 to 16 are graded (or sooner), **roll it** in the Cloudflare dashboard (My Profile → API Tokens → Roll) and put the new one in `.env.account2`.

## Next: step 17 (in the new Claude account)
- [ ] Paste the first prompt from `HANDOFF.md`.
- [ ] When asked: put `ANTHROPIC_API_KEY` into `step-17-testing-and-observability/.env` myself (never in chat), and answer the Neon question (share `step-14`, or name a graded branch to delete).

## Later
- `ANTHROPIC_API_KEY` (steps 17 and 18), a custom domain decision (step 18), GitHub Actions secrets (step 18) and Stripe test keys (step 20). Each goes only in `.env` or `.dev.vars`, never in chat.
