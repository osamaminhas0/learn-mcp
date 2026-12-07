// A DELIBERATELY BAD tool design, kept only for comparison with server.ts (see DESIGN.md).
// It is never registered on the server, so no client can call it.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    // Vague name: nothing a user says ("save a note about Karachi Foods") matches "doStuff".
    "doStuff",
    {
      // No title, no description: the model has to guess what it does and when to use it.
      // Loose schema: any action string, any data, no limits, nothing required.
      inputSchema: z.object({
        action: z.string(),
        data: z.any(),
      }),
      // No annotations: hosts must assume it might delete things and ask every time.
    },
    async ({ action }) => {
      // One tool doing four jobs, and a bare "error" the model can't act on.
      if (!["list", "get", "create", "delete"].includes(action)) {
        throw new Error("error");
      }
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
