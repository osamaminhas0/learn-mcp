import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

type ToolReply = {
  id: number;
  result: { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, unknown> };
};

// One JSON-RPC tools/call request to /mcp, as a client such as Claude would send it.
async function callTool(name: string, args: Record<string, unknown>, id = 1): Promise<ToolReply> {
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
  const text = await response.text();
  const json = text.trimStart().startsWith("{")
    ? text
    : text.split("\n").find((line) => line.startsWith("data: "))!.slice("data: ".length);
  return JSON.parse(json) as ToolReply;
}

describe("notes tools", () => {
  it("creates, reads, lists and deletes a note", async () => {
    const created = await callTool("create_note", {
      title: "Karachi Foods: price list",
      body: "Called Ali at Karachi Foods. He wants a price list on Friday.",
    });
    expect(created.result.isError).toBeFalsy();
    const noteId = created.result.structuredContent!.id as string;

    const read = await callTool("get_note", { id: noteId });
    expect(read.result.structuredContent).toMatchObject({ id: noteId, title: "Karachi Foods: price list" });

    const listed = await callTool("list_notes", {});
    const ids = (listed.result.structuredContent!.notes as Array<{ id: string }>).map((n) => n.id);
    expect(ids).toContain(noteId);

    const deleted = await callTool("delete_note", { id: noteId });
    expect(deleted.result.structuredContent).toEqual({ id: noteId, deleted: true });

    const gone = await callTool("get_note", { id: noteId });
    expect(gone.result.isError).toBe(true);
    expect(gone.result.content[0].text).toContain("List the notes");
  });

  it("returns a recoverable error when deleting a note that does not exist", async () => {
    const reply = await callTool("delete_note", { id: crypto.randomUUID() });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("nothing was deleted");
  });

  it("rejects bad input before it reaches the tool", async () => {
    const badId = await callTool("get_note", { id: "not-a-uuid" });
    expect(badId.result.isError).toBe(true);
    const emptyTitle = await callTool("create_note", { title: "", body: "x" });
    expect(emptyTitle.result.isError).toBe(true);
    const tooMany = await callTool("list_notes", { limit: 500 });
    expect(tooMany.result.isError).toBe(true);
  });

  it("pages through notes with a cursor", async () => {
    for (let i = 0; i < 3; i++) await callTool("create_note", { title: `Page note ${i}`, body: "x" });
    const first = await callTool("list_notes", { limit: 2 });
    expect((first.result.structuredContent!.notes as unknown[]).length).toBe(2);
    const cursor = first.result.structuredContent!.nextCursor as string;
    expect(cursor).toBeTruthy();
    const second = await callTool("list_notes", { limit: 2, cursor });
    expect((second.result.structuredContent!.notes as unknown[]).length).toBeGreaterThan(0);
  });

  it("keeps 20 concurrent create_note calls apart", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `concurrent-${i}`);
    const replies = await Promise.all(titles.map((title, i) => callTool("create_note", { title, body: title }, i + 1)));
    replies.forEach((reply, i) => {
      expect(reply.id).toBe(i + 1);
      expect(reply.result.structuredContent).toMatchObject({ title: titles[i], body: titles[i] });
    });
    // Every note got its own id.
    expect(new Set(replies.map((r) => r.result.structuredContent!.id)).size).toBe(20);
  });

  it("answers 404 outside /mcp", async () => {
    const response = await exports.default.fetch("https://example.com/");
    expect(response.status).toBe(404);
  });
});
