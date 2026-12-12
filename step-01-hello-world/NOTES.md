# Step 01 notes: Hello World MCP server

**Live MCP URL:** https://learn-mcp-step-01.osama-minhas333.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |

What each screenshot proves is under "How I tested it" below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

A minimal remote MCP server for Stockroom, running on Cloudflare Workers and reached over Streamable HTTP at `/mcp`, with no sign-in yet. It has two tools:

- `greet`: takes a required `name` (1 to 100 characters) and returns a greeting.
- `get_time`: takes an optional IANA `timezone` (for example `Asia/Karachi`) and returns the current time. Without a timezone it uses UTC. An unknown timezone returns a recoverable error (`isError: true`) that tells the model how to fix the call, instead of crashing.

Both tools return a short text answer plus `structuredContent` that matches their `outputSchema`, and both carry a `title` and `readOnlyHint: true`, because they only read and change nothing.

## Choices I made

- **Stateless server.** `src/index.ts` creates the handler once with Cloudflare's `createMcpHandler` (from `agents/mcp/server`). The handler holds no request data. For every request it calls `createServer()` in `src/server.ts`, which builds a fresh `McpServer` and registers the tools. Nothing about a request is kept in module scope, so concurrent callers can't see each other's data and any copy of the Worker can answer any call.
- **MCP SDK v2** (`@modelcontextprotocol/server` 2.4.0, the version `agents` 0.35.0 expects), not the v1 `@modelcontextprotocol/sdk`, and not the deprecated `McpAgent` class. The vendored `build-mcp-server` skill still shows the old way, so I checked the installed type declarations before writing the code. I used the `z.object(...)` schema form because the plain-object form is marked deprecated in SDK v2.
- **Tight input schemas with Zod**, so bad input (for example an empty name) is rejected before it reaches the tool.
- **UTC as the default timezone**, because the server runs worldwide and has no idea where the user is.
- **Pinned versions** in `package.json`, so the grader installs exactly what I tested.
- `compatibility_date` is 2026-12-07 (UTC), with no `nodejs_compat` flag, because Node.js compatibility is on by default from 2026-08-04.

## How to run it

From this folder:

```bash
npm install
npm run dev          # local server at http://localhost:8787/mcp
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime
npm run deploy       # wrangler deploy (needs `npx wrangler login` first)
```

To inspect it, run `npx @modelcontextprotocol/inspector`, choose **Streamable HTTP** and enter the local or live `/mcp` URL, then list the tools and call each one.

## How I tested it

- `test/stateless.test.ts` sends 20 concurrent `greet` calls with different names (`user-0` to `user-19`) and checks that each reply has its own name and no one else's. It also checks the bad-timezone error and the 404 outside `/mcp`.
- To prove the test can fail, I temporarily put a shared variable in module scope (a `lastName` that every request wrote to). The test failed: `user-0` got "Hello, user-19!". I removed the bug and the test passed again.
- The live URL was checked with the MCP Inspector CLI and by calling both tools.

## Clients

- **Claude:** connected as a custom connector with no sign-in; Claude called `greet` (see `claude.png`).
- **ChatGPT (8 Dec 2026):** added in ChatGPT Plugins as a custom MCP server (Server URL, no authentication). "Greet Osama in Asia/Karachi time" called the server's `greet` tool ("Checking the Current Time in Karachi") and answered "Hello, Osama!" with the Karachi date and time (`chatgpt.png`).

## Practice

Practice: 1 B, 2 D, 3 A, 4 C, 5 A, 6C, 7 B, 8 D, 9B, 10 C

## Reflection

- What I learned: I learned how to expose tools through a remote MCP server and keep request data separate.
- What was hard and how I got past it: nothing was quite tough
- What I will learn next on my own: I want to understand when Cloudflare reuses a Worker instance.
