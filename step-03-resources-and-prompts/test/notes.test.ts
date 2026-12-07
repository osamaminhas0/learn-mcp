import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

type RpcReply = { id: number; result?: any; error?: { code: number; message: string } }; // eslint-disable-line @typescript-eslint/no-explicit-any -- test replies vary by method

// One JSON-RPC request to /mcp, as a client such as Claude would send it.
async function rpc(method: string, params: Record<string, unknown> = {}, id = 1): Promise<RpcReply> {
  const response = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  const json = text.trimStart().startsWith("{")
    ? text
    : text.split("\n").find((line) => line.startsWith("data: "))!.slice("data: ".length);
  return JSON.parse(json) as RpcReply;
}

const callTool = (name: string, args: Record<string, unknown>, id = 1) =>
  rpc("tools/call", { name, arguments: args }, id);

describe("notes tools", () => {
  it("creates, reads, lists and deletes a note", async () => {
    const created = await callTool("create_note", {
      title: "Karachi Foods: price list",
      body: "Called Ali at Karachi Foods. He wants a price list on Friday.",
      tags: ["karachi-foods", "pricing"],
    });
    expect(created.result.isError).toBeFalsy();
    const noteId = created.result.structuredContent.id as string;
    expect(created.result.structuredContent.tags).toEqual(["karachi-foods", "pricing"]);

    const read = await callTool("get_note", { id: noteId });
    expect(read.result.structuredContent).toMatchObject({ id: noteId, title: "Karachi Foods: price list" });

    const listed = await callTool("list_notes", {});
    expect(listed.result.structuredContent.notes.map((n: { id: string }) => n.id)).toContain(noteId);

    const deleted = await callTool("delete_note", { id: noteId });
    expect(deleted.result.structuredContent).toEqual({ id: noteId, deleted: true });

    const gone = await callTool("get_note", { id: noteId });
    expect(gone.result.isError).toBe(true);
    expect(gone.result.content[0].text).toContain("List the notes");
  });

  it("filters the list by tag", async () => {
    await callTool("create_note", { title: "Tagged", body: "x", tags: ["lahore-traders"] });
    await callTool("create_note", { title: "Untagged", body: "x" });
    const filtered = await callTool("list_notes", { tag: "lahore-traders" });
    const titles = filtered.result.structuredContent.notes.map((n: { title: string }) => n.title);
    expect(titles).toContain("Tagged");
    expect(titles).not.toContain("Untagged");
  });

  it("rejects bad input before it reaches the tool", async () => {
    expect((await callTool("get_note", { id: "not-a-uuid" })).result.isError).toBe(true);
    expect((await callTool("create_note", { title: "", body: "x" })).result.isError).toBe(true);
    expect((await callTool("create_note", { title: "t", body: "x", tags: ["Has Spaces"] })).result.isError).toBe(true);
    expect((await callTool("list_notes", { limit: 500 })).result.isError).toBe(true);
  });

  it("returns a recoverable error when deleting a note that does not exist", async () => {
    const reply = await callTool("delete_note", { id: crypto.randomUUID() });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("nothing was deleted");
  });

  it("keeps 20 concurrent create_note calls apart", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `concurrent-${i}`);
    const replies = await Promise.all(titles.map((title, i) => callTool("create_note", { title, body: title }, i + 1)));
    replies.forEach((reply, i) => {
      expect(reply.id).toBe(i + 1);
      expect(reply.result.structuredContent).toMatchObject({ title: titles[i], body: titles[i] });
    });
    expect(new Set(replies.map((r) => r.result.structuredContent.id)).size).toBe(20);
  });
});

describe("note resources", () => {
  it("lists a new note as a note:// resource and reads its text", async () => {
    const created = await callTool("create_note", { title: "Resource note", body: "Attach me.", tags: ["demo"] });
    const id = created.result.structuredContent.id as string;

    const templates = await rpc("resources/templates/list");
    expect(templates.result.resourceTemplates[0].uriTemplate).toBe("note://{id}");

    const list = await rpc("resources/list");
    const entry = list.result.resources.find((r: { uri: string }) => r.uri === `note://${id}`);
    expect(entry).toMatchObject({ name: "Resource note", title: "Resource note", mimeType: "text/markdown" });

    const read = await rpc("resources/read", { uri: `note://${id}` });
    expect(read.result.contents[0].text).toContain("# Resource note");
    expect(read.result.contents[0].text).toContain("Attach me.");
  });

  it("gives a clear error for a note that does not exist", async () => {
    const reply = await rpc("resources/read", { uri: `note://${crypto.randomUUID()}` });
    expect(reply.error).toBeDefined();
    expect(reply.error!.message).toContain("No note exists");
  });
});

describe("summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const list = await rpc("prompts/list");
    const prompt = list.result.prompts.find((p: { name: string }) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    expect(prompt.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
  });

  it("builds a message for all notes, or for one tag", async () => {
    const all = await rpc("prompts/get", { name: "summarize_notes" });
    expect(all.result.messages[0].content.text).toContain("all my account notes");

    const tagged = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "karachi-foods" } });
    expect(tagged.result.messages[0].content.text).toContain('tagged "karachi-foods"');
    expect(tagged.result.messages[0].content.text).toContain("list_notes");
  });
});

describe("routing", () => {
  it("answers 404 outside /mcp", async () => {
    const response = await exports.default.fetch("https://example.com/");
    expect(response.status).toBe(404);
  });
});
