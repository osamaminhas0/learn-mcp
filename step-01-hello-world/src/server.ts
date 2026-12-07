import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Builds a brand-new MCP server with our tools registered.
 *
 * createMcpHandler (in index.ts) calls this once for EVERY request, so nothing
 * here outlives the request it answers. That is what makes the server
 * stateless: no request can see another request's data, and any copy of the
 * Worker can answer any call.
 */
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      // The description is a prompt for the model: say what the tool does and when to use it.
      description:
        "Returns a short, friendly greeting for the given person. Use it when the user asks you to greet or say hello to someone by name.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet, for example \"Ayesha\"."),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      // It only reads its input and changes nothing, so it is safe to call without asking.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Returns the current date and time. Use it when the user asks what time or date it is, optionally in a specific place. Pass an IANA timezone such as \"Asia/Karachi\" or \"Europe/London\"; without one, the time is given in UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("An IANA timezone name, for example \"Asia/Karachi\". Leave it out for UTC."),
      }),
      outputSchema: z.object({
        timezone: z.string(),
        iso: z.string(),
        local: z.string(),
      }),
      // Reads the clock only. The answer changes over time, so it is not idempotent in result,
      // but calling it has no side effects.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      let formatter: Intl.DateTimeFormat;
      try {
        // Intl throws a RangeError for a name it does not know, which is our validation.
        formatter = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        });
      } catch {
        // A recoverable error: isError tells the model the call failed and the text says how to fix it.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${zone}" is not a valid IANA timezone. Try a name like "Asia/Karachi", "America/New_York" or "UTC".`,
            },
          ],
        };
      }

      const now = new Date();
      const result = { timezone: zone, iso: now.toISOString(), local: formatter.format(now) };
      return {
        content: [{ type: "text", text: `Current time in ${zone}: ${result.local}.` }],
        structuredContent: result,
      };
    },
  );

  return server;
}
