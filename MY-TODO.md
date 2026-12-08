# My to-do list (things only I can do)

Claude builds, tests, deploys and commits each step. These are the parts left for me.

## For every step
- [ ] Answer the step's practice questions myself (without AI) and write the line `Practice: 1 B, 2 D, ...` in that step's `NOTES.md`, then mark them using the answers.
- [ ] Write the three Reflection lines in that step's `NOTES.md`, in my own words.
- [ ] Connect the step's live `/mcp` URL in Claude and in ChatGPT, try the prompts in `NOTES.md`, and save the screenshots as `claude.png` and `chatgpt.png` in the step folder.
- [ ] In GitHub Desktop: tag the step's commit `step-NN-done`, then **Push origin**.

## Step 07
- [ ] Connect https://learn-mcp-step-07.osama-minhas333.workers.dev/mcp in Claude and sign up as **user 1**. Tell Claude your email, and Claude will run `npm run db:seed -- <email> --production` so you see data.
- [ ] Sign up as **user 2** with a second email, in ChatGPT or a private window. Their company is named "<name>'s company". Tell Claude the email and that name. Claude will run `npm run db:make-dedicated` to place it on the enterprise tier.
- [ ] Screenshots: user 1 and user 2 each listing their own orders, and user 1 asking for order E-1, which is refused or not found. Take them in Claude (`claude.png`) and ChatGPT (`chatgpt.png`).
