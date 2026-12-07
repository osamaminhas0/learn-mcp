import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created ONCE, when the Worker starts. It holds no request data, only the
// recipe: "for each request, call createServer() and let that server answer".
// Building it here (not inside fetch) is safe for exactly that reason.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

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
