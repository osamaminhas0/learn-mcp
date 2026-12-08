# 2026-12-08 (afternoon): ChatGPT for steps 1 to 3, two real users on step 7

A support session, not a build session: no server code changed. The user took screenshots; Claude checked them, seeded data, fixed NOTES, committed and pushed.

## What was done

- **Remaining-work guide** `GUIDE-steps-01-09-remaining.md` (status table for steps 1 to 9 and how to do each item). Its table was a snapshot at the start of the session; `MY-TODO.md` holds the live checklist.
- **Steps 1 to 3 in ChatGPT: done.** `chatgpt.png` (plus `-2`, `-3`) in each folder, ChatGPT result lines written in each NOTES, step 2's "Results in Claude" filled from `claude.png`. Commits 59966db and the step 3 menu note after it, **pushed** to origin at the user's request.
- **Step 7 users:**
  - user 1 `osama.minhas333@gmail.com`, "Osama Minhas's company", shared tier, seeded with 141 orders on the production branch; its currency was set to USD during the user's Claude test;
  - user 2 `armanbusinesses9@gmail.com`, "Arman Businesses's company", moved to the dedicated tier with `db:make-dedicated` (141 sample orders in `stockroom-enterprise`).
- **Step 7 NOTES corrected** (commit 0e7fa47): the "Show order E-1" prompt was wrong (see below), replaced by a create-order-then-check-from-user-2 test; the PKR/USD limitation noted.

## Decisions and why

- **E-1 was dropped from the live test.** E-1 exists only in the test fixtures (`test/tenancy/cross-tenant.test.ts`), and no tool looks an order up by reference, so in production the prompt can only fail for the wrong reason. The live proof is now: user 1 creates an order today, user 2 lists today's orders and doesn't see it, and the two companies' settings differ (USD vs PKR). The cross-company read stays proven by the test suite.
- **Currency is a preference, not a conversion.** Prices are stored in PKR and the tool descriptions say "Pakistani rupees". Documented as a known limitation rather than changed in a step that is already graded-ready.
- **Step 7's old screenshots were left uncommitted.** They were taken before seeding and with both clients signed in as the same user, so they prove nothing about isolation. They stay untracked until the user retakes them.

## What tripped the user up (worth putting in later guides)

- **ChatGPT desktop app, Settings → Plugins → MCPs** is the local/STDIO and bearer-token form; it has no OAuth. The working place was **chatgpt.com → Plugins → Add → custom MCP server** (Connection: Server URL, Authentication: OAuth, or none for steps 1 to 3).
- **Same Stockroom login reused.** The Stockroom sign-in cookie in Chrome signs ChatGPT in as user 1 automatically. Fix: delete the step's site data at `chrome://settings/content/all` (search `osama-minhas333`) or use an Incognito window, then reconnect and choose **Create account** with a second email. The ChatGPT account itself can stay the same.
- **ERR_QUIC_PROTOCOL_ERROR** on step 4's authorize page. The server was fine (the authorize URL returns 302 by curl). The fix is to reload, or turn QUIC off at `chrome://flags/#enable-quic`, or check the antivirus web shield or VPN. Not yet confirmed which fix worked.
- **One chat per step.** Step 3's prompt sent in the step 2 chat was answered from chat history, with no tool call.

## Grade estimate given to the user (steps 1 to 3)

Each step is about 9 to 10 out of 10. Two risks:
1. The NOTES point ("in your own words"): the reflections were written with Claude, so the user should rewrite them.
2. The tags `step-01/02/03-done` point at commits from before the ChatGPT screenshots. The user was offered a move of the tags (deleting the remote tags and pushing them again); this is **not done and not yet answered**.

## Unfinished

- Step 7: retake `claude.png` (user 1: list orders, create a Hassan Stores order today) and `chatgpt.png` (user 2: which companies, today's orders, settings = PKR). Then fill the NOTES results, Practice and Reflection (the user's own), and tag.
- Steps 4 to 6: ChatGPT screenshots (step 4 is blocked on the QUIC error), NOTES lines, step 4 defence video, tags 04 and 05.
- Steps 8 and 9: sign-ups and seeding have not started.
- The decision on moving the old tags.

## Next session starts at

Read `PROJECT_MEMORY.md` and `MY-TODO.md`. Then help the user with ChatGPT for step 4 (check the QUIC fix first), steps 5 and 6 (**Sign in** as user 1, data already seeded), and then step 7's retake. After that, steps 8 and 9 (sign-ups, then `db:seed`, `db:make-dedicated` and `embed -- --production`), and then step 10.
