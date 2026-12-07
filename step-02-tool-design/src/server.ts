import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createNote, deleteNote, getNote, listNotes } from "./notes";

// Bindings such as env.NOTES are configuration, the same for every request, so
// reading them from cloudflare:workers is safe. Request data never goes in module scope.

const noteSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  createdAt: z.string(),
});

const noteIdInput = z
  .uuid()
  .describe("The note's id, exactly as list_notes or create_note returned it.");

// A failed call the model can recover from: isError plus a message saying what to do next.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

/**
 * Builds a brand-new MCP server for ONE request (createMcpHandler calls this
 * every time), so no request can see another request's data.
 */
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      // Names and first words matter: claude.ai searches tools by the user's words.
      description:
        "Lists the saved account notes (id, title and date), in no particular order. Use it when the user asks what notes exist, wants to find a note, or you need a note's id. Returns up to `limit` notes; if `nextCursor` is set, call again with it to get the next page.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("How many notes to return, 1 to 50. Defaults to 20."),
        cursor: z
          .string()
          .max(1000)
          .optional()
          .describe("The nextCursor from a previous list_notes call, to get the next page."),
      }),
      outputSchema: z.object({
        notes: z.array(z.object({ id: z.string(), title: z.string(), createdAt: z.string() })),
        nextCursor: z.string().optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      const result = await listNotes(env.NOTES, limit, cursor);
      const text =
        result.notes.length === 0
          ? "There are no notes yet."
          : result.notes.map((n) => `- ${n.title} (id ${n.id}, ${n.createdAt})`).join("\n") +
            (result.nextCursor ? "\nMore notes are available: pass nextCursor to see them." : "");
      return { content: [{ type: "text", text }], structuredContent: result };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read an account note",
      description:
        "Reads one account note in full (title, body and date) by its id. Use it when the user wants the details of a specific note. If you only know the topic, list the notes first to find the id.",
      inputSchema: z.object({ id: noteIdInput }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await getNote(env.NOTES, id);
      if (!note) {
        return toolError(`No note has the id ${id}. List the notes to see the ids that exist.`);
      }
      return {
        content: [{ type: "text", text: `${note.title} (${note.createdAt})\n\n${note.body}` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Saves a new account note, such as what a customer asked for on a sales call. Use it when the user asks you to note, record, save or remember something. Returns the new note with its id.",
      inputSchema: z.object({
        title: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("A short title, for example \"Karachi Foods: price list on Friday\"."),
        body: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .describe("The note itself, up to 2,000 characters."),
      }),
      outputSchema: noteSchema,
      // It adds data but never changes or removes existing notes, and each call makes a new note.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, body }) => {
      const note = await createNote(env.NOTES, title, body);
      return {
        content: [{ type: "text", text: `Saved the note "${note.title}" (id ${note.id}).` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently deletes one account note by its id. Use it only when the user clearly asks to delete or remove a specific note. This cannot be undone.",
      inputSchema: z.object({ id: noteIdInput }),
      outputSchema: z.object({ id: z.string(), deleted: z.boolean() }),
      // destructiveHint lets Claude and ChatGPT ask the user before running it.
      // Deleting the same id twice changes nothing more, so it is idempotent.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const deleted = await deleteNote(env.NOTES, id);
      if (!deleted) {
        return toolError(`No note has the id ${id}, so nothing was deleted. List the notes to check the id.`);
      }
      return {
        content: [{ type: "text", text: `Deleted the note ${id}.` }],
        structuredContent: { id, deleted: true },
      };
    },
  );

  return server;
}
