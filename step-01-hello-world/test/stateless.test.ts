import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// One JSON-RPC tools/call request to our Worker's /mcp endpoint, exactly as a
// client such as Claude would send it.
async function callTool(name: string, args: Record<string, unknown>, id: number) {
  const response = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(response.status).toBe(200);

  // The reply may come as plain JSON or as one server-sent event ("data: {...}").
  const text = await response.text();
  const json = text.trimStart().startsWith("{")
    ? text
    : text.split("\n").find((line) => line.startsWith("data: "))!.slice("data: ".length);
  return JSON.parse(json) as {
    id: number;
    result: { isError?: boolean; structuredContent?: { greeting?: string } };
  };
}

describe("stateless server", () => {
  it("keeps 20 concurrent greet calls apart", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `user-${i}`);

    // Fire all 20 at once: if any state were shared between requests,
    // this is where one caller's name would leak into another's reply.
    const replies = await Promise.all(names.map((name, i) => callTool("greet", { name }, i + 1)));

    replies.forEach((reply, i) => {
      expect(reply.id).toBe(i + 1);
      expect(reply.result.isError).toBeFalsy();
      expect(reply.result.structuredContent?.greeting).toContain(`Hello, ${names[i]}!`);
      // And no other caller's name appears in this reply.
      for (const other of names) {
        if (other !== names[i]) {
          expect(reply.result.structuredContent?.greeting).not.toContain(`${other}!`);
        }
      }
    });
  });

  it("returns a recoverable error for an unknown timezone", async () => {
    const reply = await callTool("get_time", { timezone: "Mars/Base" }, 99);
    expect(reply.result.isError).toBe(true);
  });

  it("answers 404 outside /mcp", async () => {
    const response = await exports.default.fetch("https://example.com/");
    expect(response.status).toBe(404);
  });
});
