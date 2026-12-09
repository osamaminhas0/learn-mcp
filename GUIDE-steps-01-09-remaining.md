# Steps 1 to 9: kya baqi hai aur kaise karna hai

> **Purana snapshot (2026-12-08).** Neeche wali status table ab sahi nahi: steps 1 se 16 complete aur tagged hain (sirf defence videos baqi). Live list `MY-TODO.md` mein hai, naye account ke liye `HANDOFF.md`. How-to sections ab bhi kaam ke hain.

Snapshot taken on the morning of 2026-12-08 (for current status see `MY-TODO.md`; steps 1–3 ChatGPT are done and step 7 users are ready). Checked from `PROJECT_MEMORY.md`, `MY-TODO.md`, the journal, git tags and every step's `NOTES.md`.

Code, tests, deploy and commits for steps 1 to 9 are **done** (Claude). Sab Workers live hain. Baqi sirf woh kaam hai jo sirf aap kar sakte ho.

## Ek nazar mein (status table)

| Step | claude.png | chatgpt.png | NOTES TODOs | Practice | Reflection | Defence video | Tag |
|---|---|---|---|---|---|---|---|
| 01 | ✅ | ❌ | ChatGPT line | ✅ | ✅ | – | ✅ |
| 02 | ✅ | ❌ | "Results in Claude / ChatGPT" | ✅ | ✅ | – | ✅ |
| 03 | ✅ | ❌ | ChatGPT line | ✅ | ✅ | – | ✅ |
| 04 | ✅ | ❌ | ChatGPT line + video link | ✅ | ✅ | ❌ **milestone** | ❌ |
| 05 | ✅ | ❌ | ChatGPT line | ✅ | ✅ | – | ❌ |
| 06 | ✅ | ❌ | ChatGPT line | ✅ | ✅ | – | ✅ |
| 07 | ❌ | ❌ | – | ❌ | ❌ | – | ❌ |
| 08 | ❌ | ❌ | video link | ❌ | ❌ | ❌ **milestone** | ❌ |
| 09 | ❌ | ❌ | – | ❌ | ❌ | – | ❌ |

Also: steps 7, 8 aur 9 mein abhi koi data nahi (companies khali hain) jab tak aap sign up karke emails Claude ko nahi dete. Aur step 8/9 ke GitHub Actions runs ko green check karna hai.

---

## Common how-to (har step mein yehi kaam)

### A. ChatGPT mein server connect karna
1. ChatGPT → **Settings** → **Apps & Connectors** → **Advanced** → **Developer mode** ON.
2. **Create** (new connector). URL: `https://learn-mcp-step-NN.osama-minhas333.workers.dev/mcp`
3. Auth: steps 1 to 3 = **No authentication**. Step 4 onwards = **OAuth** (sign-in page khulega, wahan sign up / sign in).
4. Nayi chat mein connector on karo, phir step ke `NOTES.md` wale prompts try karo.

### B. Claude mein connect karna
claude.ai → **Settings** → **Connectors** → **Add custom connector** → same `/mcp` URL. Step 4+ par sign in karna hoga.

### C. Screenshot
Jis screenshot mein **tool call** aur jawab dono nazar aayein, usse step folder mein `claude.png` / `chatgpt.png` naam se save karo (extra shots `claude-2.png` waghaira chal jate hain).

### D. NOTES.md mein TODO line bharna
"TODO" ki jagah 1-2 line apne lafzon mein: kaun sa tool chala, kya jawab aaya, Claude aur ChatGPT mein kya farq tha.

### E. Practice (khud, bina AI)
Step README ke `## Practice questions` khud solve karo, `Practice: 1 B, 2 D, ...` line NOTES mein likho, phir `### Answers` khol kar khud check karo. (Graded nahi, lekin exam prep ke liye asli faida tabhi hai jab khud karo.)

### F. Reflection (khud)
Teen lines apne lafzon mein: What I learned / What was hard and how I got past it / What I will learn next on my own. Steps 1–6 ki reflections Claude ke saath likhi gayi thin; behtar hai unhein bhi ek baar apne lafzon mein dobara likh lo, kyunke defence video mein yehi samjhana hoga.

### G. Defence video (milestones: step 4, 8, aur aage 10, 15, 18)
- Max ~5 minute screen recording, **apne lafzon mein** (script parh kar nahi).
- Do cheezein: (1) ek tool end to end samjhao, (2) ek tenant-isolation decision samjhao.
- YouTube par **Unlisted** upload, link `NOTES.md` mein "Project defence video:" ke saamne.
- Pass/fail gate hai: is ke baghair milestone pass nahi hota.

### H. Commit, tag, push (GitHub Desktop)
1. Changes tab mein files dekho, summary likho (e.g. `step-04: chatgpt screenshot and defence link`), **Commit to main**.
2. **History** → us commit par right-click → **Create Tag…** → `step-NN-done`.
3. **Push origin** (tags bhi jaate hain).
- Jo tags pehle se push ho chuke (01, 02, 03, 06), unhein **move mat karo**; naye screenshots bas naye commit mein push kar do.

---

## Step by step

### Step 01 (hello world) — 10 min
1. ChatGPT mein connect (No auth). Prompt: "Greet Osama" type kuch, taake `greet` tool chale.
2. `chatgpt.png` save. NOTES line 46 ka TODO bharo.
3. Commit + push. (Tag pehle se hai.)

### Step 02 (tool design) — 15 min
1. ChatGPT mein connect (No auth). NOTES ke 5 prompts chalao (create_note, list_notes, get_note, delete_note confirm).
2. `chatgpt.png` save.
3. NOTES line 68: "Results in Claude: ... Results in ChatGPT: ..." dono bharo (kitne prompts par sahi tool chala).
4. Commit + push.

### Step 03 (resources and prompts) — 15 min
1. ChatGPT mein connect. Ek resource aur ek prompt use karne ki koshish karo.
2. NOTES line 88: ChatGPT resources/prompts ko kaise dikhata hai (ya nahi dikhata) likho. `chatgpt.png` save.
3. Commit + push.

### Step 04 (auth) — milestone, ~1 ghanta
1. ChatGPT mein connect (**OAuth**), sign in, notes tools try karo. `chatgpt.png` save, NOTES line 78 bharo.
2. **Defence video** record karo (G dekho). Suggestion: ek tool (jaise `create_note`) request se KV tak, aur notes har user/company ke liye alag kaise rehte hain. Link NOTES line 80 par.
3. Commit, tag **`step-04-done`**, push.

### Step 05 (relational databases) — 15 min
1. ChatGPT (OAuth) mein connect, schema tools try karo (`describe_schema` waghaira). `chatgpt.png`, NOTES line 195 bharo.
2. Commit, tag **`step-05-done`**, push.

### Step 06 (Neon production) — 15 min
1. ChatGPT mein orders page karo aur ek order create karo. `chatgpt.png`, NOTES line 103 bharo.
2. Commit + push. (Tag pehle se hai.)

### Step 07 (multi-tenancy) — pehle data, phir screenshots
1. Claude mein step-07 URL connect karo aur **user 1** ki email se sign up.
2. Doosri email se **user 2** sign up (ChatGPT mein ya private window). Us ki company ka naam "<naam>'s company" hoga.
3. Claude ko batao: user 1 email, user 2 email, user 2 company name. Claude chalayega `db:seed -- <email> --production` aur `db:make-dedicated`.
4. Prompts (NOTES "Trying it"): user 1 "List my last 5 orders", "Change our currency to USD", "Show order E-1" (not found hona chahiye). User 2 "List my orders", "What are my company settings?"
5. `claude.png` + `chatgpt.png`: dono users apne orders dekhte hue + E-1 refuse.
6. Practice (E) + Reflection (F). Commit, tag **`step-07-done`**, push.

### Step 08 (pgvector search) — milestone
1. Step 7 jaisa: Claude mein user 1, ChatGPT/private window mein user 2 sign up; dono emails + company name Claude ko do. Claude seed + `db:make-dedicated` + `embed -- --production` chalayega.
2. Prompts (NOTES 78–82): 12% discount (cited answer), cricket team (abstain), roti (Chakki Atta), 7% dono companies se (alag jawab = bonus shot), admin-only add policy.
3. `claude.png` (cited answer) + `chatgpt.png` (abstention ya cited).
4. **Defence video**: `search_sales_policy` end to end, aur search ek hi company ke andar kyun rehta hai (RLS + dedicated database). Link NOTES mein.
5. GitHub par **Actions** tab → `step-08` workflow green hai check karo.
6. Practice + Reflection. Commit, tag **`step-08-done`**, push.

### Step 09 (MCP Apps widgets)
1. Step 9 URL par sign up, email Claude ko do (seed ke liye; step 7/8 wali emails reuse kar sakte ho, phir bhi har step ka D1 alag hai, is liye har step par alag sign up hoga).
2. Prompts (NOTES 65–69): "Show me our orders from this year" (table), "Chart our sales by product" (chart), "Place an order for Hassan Stores, 3 bags of Basmati Rice" (form), light/dark switch.
3. `claude.png` + `chatgpt.png` widget ke saath. Agar ChatGPT widget ki jagah text dikhaye, wohi screenshot lo aur NOTES mein likh do.
4. Actions → `step-09` workflow green check.
5. Practice + Reflection. Commit, tag **`step-09-done`**, push.

---

## Suggested order (fastest)
1. Steps 7, 8, 9 par **sign up** karke emails Claude ko bhejo (yeh blocker hai; Claude seeding kar dega).
2. Jab tak seeding ho, steps 1–6 ke **ChatGPT screenshots** + NOTES lines (1 sitting, ~1.5 ghanta).
3. Steps 7–9 screenshots.
4. Practice + Reflection 7–9.
5. Defence videos 4 aur 8.
6. Tags 04, 05, 07, 08, 09 + Push origin, Actions green check.
7. Phir Claude step 10 shuru karega.
