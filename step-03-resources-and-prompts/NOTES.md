# Step 03 notes: Resources and prompts

**Live MCP URL:** https://learn-mcp-step-03.osama-minhas333.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |
| More: [claude-2.png](screenshots/claude-2.png) | More: [chatgpt-2.png](screenshots/chatgpt-2.png) |

What each screenshot proves is under "How I tested it" below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

The step 2 notes server, now reachable three ways. It has its own KV namespace (`learn-mcp-step-03-notes`), so step 2's data stays separate.

- **Tools** (unchanged, plus tags): `list_notes` (now with an optional `tag` filter), `get_note`, `create_note` (now with up to 5 optional tags such as `karachi-foods`), `delete_note`.
- **Resources:** every note is a resource at `note://{id}`. `resources/list` lists the notes by title, and `resources/read` returns the note as markdown text (title, tags, date, body). A note that doesn't exist gives a `ResourceNotFoundError` that names the URI.
- **Prompt:** `summarize_notes`, with an optional `tag`. Its message asks the model to find the notes with `list_notes` (following `nextCursor`), read them with `get_note` or their `note://` resource, and summarize the main points, the follow-ups with dates, and which customer each point is about.
- **List-changed notification:** creating or deleting a note calls `notify.resourcesChanged()`, which sends `notifications/resources/list_changed` to clients listening for it.

## Tool, resource or prompt?

The difference is who decides to use it.

| Feature | Kind | Who picks it | Why |
| --- | --- | --- | --- |
| `create_note`, `delete_note` | Tool | The model | They change data and the model decides when the user's words call for it. |
| `list_notes`, `get_note` | Tool | The model | The model needs to find and read notes in the middle of a task, for example while running the prompt. |
| `note://{id}` | Resource | The app or the user | A rep chooses a specific note to attach to a chat as context. Read-only data at a fixed address is exactly what a resource is for. |
| `summarize_notes` | Prompt | The user | A manager picks "summarize my notes" from a menu to start a task. It is a template for the user's request, not an action. |

Should anything move? Reading a note is both a tool (`get_note`) and a resource on purpose: the model can't attach a resource by itself in every client, and a person can't call a tool from a menu, so each audience gets its own door to the same data. Nothing else should move.

## Why the notification only reaches some clients

`notify.resourcesChanged()` publishes to the handler's event bus, and by default that bus lives in the memory of one Worker copy (isolate). Only a client with an open `subscriptions/listen` stream on that same copy hears it. Cloudflare can run many copies, so a client listening on another copy won't be told. That's fine here: the notification is only a hint ("the list changed, fetch it again"), every client can call `resources/list` whenever it wants, and nothing is lost if a hint is missed. Delivering to every copy would need a shared place such as a Durable Object, which comes in step 11.

### Watching it arrive

Run `npm run dev` in this folder (the commands below use port 8788, so start it with `npx wrangler dev --port 8788` if step 1 is already on 8787). Then, in Git Bash, run the first command and leave it open:

```bash
META='"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}'
curl -N -X POST http://localhost:8788/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: subscriptions/listen' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":\"listen-1\",\"method\":\"subscriptions/listen\",\"params\":{\"notifications\":{\"resourcesListChanged\":true},$META}}"
```

In a second Git Bash window, create a note:

```bash
META='"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}'
curl -X POST http://localhost:8788/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: tools/call' -H 'Mcp-Name: create_note' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"create_note\",\"arguments\":{\"title\":\"Listen demo\",\"body\":\"x\"},$META}}"
```

The first window first shows `notifications/subscriptions/acknowledged`, then `notifications/resources/list_changed` as soon as the note is created. (In the 2026-07-28 protocol each request repeats its protocol version and capabilities in `_meta`, and the `Mcp-Method` header must match the method in the body, otherwise the server refuses the request.)

## Why prompts are rarely used, and how skills differ

Prompts are still in the MCP spec and not deprecated, but few servers use them. A prompt only runs when a person finds it in a client's menu and picks it, clients show prompts in different places or not at all, and the model can't load one by itself when it would help. A skill served over MCP (step 10) is reusable know-how that the **model** discovers and loads when a task needs it, so it works without the user knowing it exists, loads only when relevant (saving context), and doesn't depend on each client building a prompt menu. So this step keeps the prompt small, and step 10 moves reusable procedures to skills.

## How to run it

From this folder:

```bash
npm install
npm run dev          # local server at http://localhost:8787/mcp (local KV, not the real one)
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime
npm run deploy       # wrangler deploy
```

The KV namespace was created once with `npx wrangler kv namespace create learn-mcp-step-03-notes`; its id is in `wrangler.jsonc`.

## How I tested it

`test/notes.test.ts` (10 tests, in the Workers runtime against a local KV):

- the notes tools: create, read, list, delete, then a recoverable error; the tag filter; bad input (non-UUID id, empty title, a tag with spaces, `limit` 500) rejected; deleting a missing note; 20 concurrent creates kept apart;
- resources: the `note://{id}` template is listed, a new note appears in `resources/list`, `resources/read` returns its text, and a missing note gives a clear error;
- the prompt: listed with an optional `tag` argument, and `prompts/get` builds the right message with and without a tag;
- 404 outside `/mcp`.

The live URL was checked by creating a tagged note, finding it in `resources/list`, reading it with `resources/read`, getting the prompt with a tag, and deleting the note. The notification was checked locally with the two commands above.

## Trying it in clients

- **Claude:** add the connector (URL above, no sign-in). Attach a note with **+** and the connector's resources (if the client lists them), and run the prompt from the **+** menu or by typing `/`. If a client doesn't show resources or prompts, use the MCP Inspector: `npx @modelcontextprotocol/inspector`, choose **Streamable HTTP**, enter the URL, then open the **Resources** and **Prompts** tabs.
- **Results in Claude (Claude Desktop, 7 Dec 2026):** the prompt shows up under **+ → Plugins** as "Summarize my notes". Picking it attached the prompt's text to the chat (`summarize_notes_text`), and the model then called `list_notes` with the tag `karachi-foods` and `get_note` for the one matching note, and gave the main point, the follow-up with its date, and the customer (`claude.png`). Claude's **+** menu showed no picker for the connector's `note://` resources, so the resource is shown in the MCP Inspector instead (`claude-2.png`): connected to the live URL over Streamable HTTP, the Resources tab lists one URI and the `note://{id}` template, and reading the URI returns the note as `text/markdown` with its title, tag, date and body. At first the Inspector showed every listed note as "Account note", because a listed resource with no `title` of its own takes the template's title. I fixed it by giving each listed note `title: n.title`, added a test that fails without the fix, and redeployed; the live `resources/list` now names the note "Karachi Foods: price list by Friday".
- **ChatGPT (8 Dec 2026):** connected in ChatGPT Plugins with no authentication, in a new chat with only this server selected. "Save a note: called Ali at Karachi Foods ... Tag it karachi-foods" saved the note with its tag, and "Summarize my notes about Karachi Foods" called the server ("Retrieved note details": 1 note found, tag `karachi-foods`) and summarised the contact, the request, the Friday 11 December deadline and the action (`chatgpt.png`, `chatgpt-2.png`). A first try in the step 2 chat answered from the chat history without calling this server, so each step needs its own chat. ChatGPT's **+** menu shows this server's items under step 3 (the `summarize_notes` prompt and the note resources), so unlike Claude Desktop it offers them for picking in the chat.

## Practice

Practice: 1 D, 2 A, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D, 10 B

## Reflection

What I learned: I learned how resources expose saved information and prompts give the model a reusable starting point for working with it.
What was hard and how I got past it: Claude did not show a resource picker, and Inspector initially gave every note the same title. I checked resources in Inspector and added each note's own title to the resource listing.
What I will learn next on my own: I want to understand how resource-change notifications behave across different clients.
