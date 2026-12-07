import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created ONCE, when the Worker starts. It holds no request data, only the
// recipe: "for each request, call createServer() and let that server answer".
// The factory runs later, at request time, so it can safely hand the server
// this handler's notify controls (used to announce that the note list changed).
const mcpHandler = createMcpHandler(() => createServer(mcpHandler.notify), { route: "/mcp" });

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    // Anything else is not part of this server.
    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
