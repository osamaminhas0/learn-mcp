# Step 02 notes: Designing good tools

**Live MCP URL:** https://learn-mcp-step-02.osama-minhas333.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png), [chatgpt-3.png](screenshots/chatgpt-3.png) |

What each screenshot proves is under "How I tested it" below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

The step 1 server became Stockroom's account-notes server, for sales reps' notes such as "called Ali at Karachi Foods, wants a price list on Friday". It has four tools, and the notes are stored in a Workers KV namespace (`learn-mcp-step-02-notes`, bound as `NOTES`):

| Tool | Input | Annotations |
| --- | --- | --- |
| `list_notes` | `limit` 1 to 50 (default 20), optional `cursor` for the next page | `readOnlyHint` |
| `get_note` | `id` (a UUID) | `readOnlyHint` |
| `create_note` | `title` 1 to 100 characters, `body` 1 to 2,000 | not read-only, not destructive |
| `delete_note` | `id` (a UUID) | `destructiveHint`, `idempotentHint` |

Every tool returns a short text summary plus `structuredContent` that matches its `outputSchema`. A missing note returns `isError: true` with a message that says what to do next, instead of throwing.

`src/bad-tool.ts` is a deliberately bad version (`doStuff`, no description, `action: string`, `data: any`), never registered. `DESIGN.md` compares it with the real tools.

## Choices I made

- **KV, not memory.** Cloudflare runs many copies of the Worker and can restart any of them, so a note kept in memory would be invisible to the next copy and lost on restart. KV is readable by every copy. It is eventually consistent (a change can take up to a minute to reach other regions), which is fine for notes.
- **One storage module.** `src/notes.ts` holds all KV access, and every key is built by one function, `noteKey(id)`. In step 4 each company gets its own key prefix, and that is the only function that must change.
- **Titles in KV metadata**, so `list_notes` returns titles from one `list` call instead of reading every note.
- **Pagination** with `limit` and `cursor`, so a long list never floods the model's context.
- **Names and first words in the user's language** ("note", "save", "remember"), because claude.ai finds a connector's tools by searching for the user's words.
- **Annotations** tell the host which calls are safe: the read tools can run without asking, and `delete_note` is marked destructive so Claude and ChatGPT ask the user before deleting.
- **`env` from `cloudflare:workers`.** The per-request factory needs the `NOTES` binding, and `createMcpHandler` doesn't pass `env` to it. Bindings are configuration, the same for every request, so importing them is safe; no request data is kept in module scope.
- I corrected one description during review: it first said the list was "newest first", but KV returns keys in key order and the ids are random, so it now says "in no particular order".

## How to run it

From this folder:

```bash
npm install
npm run dev          # local server at http://localhost:8787/mcp (uses a local KV, not the real one)
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime
npm run deploy       # wrangler deploy
```

The KV namespace was created once with `npx wrangler kv namespace create learn-mcp-step-02-notes`, and its id is in `wrangler.jsonc` (an id, not a secret).

## How I tested it

`test/notes.test.ts` runs in the Workers runtime against a local KV:

- create, read, list and delete a note, then check that reading it again gives a recoverable error;
- deleting a note that doesn't exist gives a clear error;
- bad input (a non-UUID id, an empty title, `limit` 500) is rejected by the schema;
- paging with `limit` and `cursor`;
- 20 concurrent `create_note` calls each get their own title back and their own id;
- 404 outside `/mcp`.

The live URL was checked by creating, reading, listing and deleting a note.

## Tool-selection prompts

These don't name any tool. Each should make the model pick the tool in brackets.

1. "Make a note: called Ali at Karachi Foods, he wants our price list by Friday." (`create_note`)
2. "What notes do I have so far?" (`list_notes`)
3. "Remind me what Ali from Karachi Foods asked for." (`list_notes`, then `get_note`)
4. "Remember that Lahore Traders want delivery moved to Monday." (`create_note`)
5. "Remove the Karachi Foods note, it's done." (`list_notes` to find it, then `delete_note`, which should ask me to confirm)

Results in Claude (7 Dec 2026): sent one at a time, prompts 1 and 4 each called `create_note` ("Save an account note") without naming a tool, with the date filled in from the message (`claude.png`, `claude-2.png`).

Results in ChatGPT (8 Dec 2026): connected in ChatGPT Plugins with no authentication. I sent all five prompts in one message; it created the Karachi Foods and Lahore Traders notes, listed them, answered the Ali reminder from the saved note, and deleted the Karachi Foods note only after confirming ("Confirmed and deleted"), leaving only the Lahore Traders note (`chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`).

## Practice

Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D


## Reflection

What I learned: I learned that a tool's name, description and input schema affect how naturally the model uses it. KV also keeps notes available after a request ends.
What was hard and how I got past it: Accessing KV from the Worker was confusing at first. Using the Workers environment binding and keeping storage operations in one module helped me understand the flow.
What I will learn next on my own: I want to check how quickly a newly saved note appears when it is read from another location.
