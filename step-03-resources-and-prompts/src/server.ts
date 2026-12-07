import {
  McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
  type ServerNotifier,
} from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createNote, deleteNote, getNote, listNotes, type Note } from "./notes";

// Bindings such as env.NOTES are configuration, the same for every request, so
// reading them from cloudflare:workers is safe. Request data never goes in module scope.

const tagSchema = z
  .string()
  .regex(/^[a-z0-9-]{1,30}$/, "Use 1 to 30 lowercase letters, digits or hyphens, for example karachi-foods.")
  .describe("A tag such as \"karachi-foods\" or \"pricing\": lowercase letters, digits and hyphens.");

const noteSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  createdAt: z.string(),
});

const noteIdInput = z
  .uuid()
  .describe("The note's id, exactly as list_notes or create_note returned it.");

// Resources are addressed by URI. One template covers every note.
const NOTE_URI_TEMPLATE = "note://{id}";
const noteUri = (id: string) => `note://${id}`;

// The text a resource returns: what a person would want attached to a chat.
function noteAsText(note: Note): string {
  const tags = note.tags.length ? `Tags: ${note.tags.join(", ")}\n` : "";
  return `# ${note.title}\n${tags}Created: ${note.createdAt}\n\n${note.body}`;
}

// A failed call the model can recover from: isError plus a message saying what to do next.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

/**
 * Builds a brand-new MCP server for ONE request (createMcpHandler calls this
 * every time), so no request can see another request's data.
 *
 * `notify` is the handler's way to announce changes. It carries no request
 * data, only a channel to the open subscriptions/listen streams.
 */
export function createServer(notify: ServerNotifier): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });

  // ---------- Tools: the MODEL decides when to call these. ----------

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "Lists the saved account notes (id, title, tags and date), in no particular order. Use it when the user asks what notes exist, wants to find a note, or you need a note's id. Pass `tag` to see only notes with that tag. Returns up to `limit` notes; if `nextCursor` is set, call again with it to get the next page.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20).describe("How many notes to return, 1 to 50. Defaults to 20."),
        cursor: z.string().max(1000).optional().describe("The nextCursor from a previous list_notes call, to get the next page."),
        tag: tagSchema.optional(),
      }),
      outputSchema: z.object({
        notes: z.array(z.object({ id: z.string(), title: z.string(), tags: z.array(z.string()), createdAt: z.string() })),
        nextCursor: z.string().optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor, tag }) => {
      const result = await listNotes(env.NOTES, limit, cursor, tag);
      const lines = result.notes.map(
        (n) => `- ${n.title} (id ${n.id}${n.tags.length ? `, tags ${n.tags.join(", ")}` : ""}, ${n.createdAt})`,
      );
      const text =
        (lines.length ? lines.join("\n") : tag ? `No notes with the tag "${tag}" on this page.` : "There are no notes yet.") +
        (result.nextCursor ? "\nMore notes are available: pass nextCursor to see them." : "");
      return { content: [{ type: "text", text }], structuredContent: result };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read an account note",
      description:
        "Reads one account note in full (title, body, tags and date) by its id. Use it when the user wants the details of a specific note. If you only know the topic, list the notes first to find the id.",
      inputSchema: z.object({ id: noteIdInput }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await getNote(env.NOTES, id);
      if (!note) return toolError(`No note has the id ${id}. List the notes to see the ids that exist.`);
      return { content: [{ type: "text", text: noteAsText(note) }], structuredContent: note };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Saves a new account note, such as what a customer asked for on a sales call. Use it when the user asks you to note, record, save or remember something. Add tags (for example the customer's name) when they help find the note later. Returns the new note with its id.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(100).describe("A short title, for example \"Karachi Foods: price list on Friday\"."),
        body: z.string().trim().min(1).max(2000).describe("The note itself, up to 2,000 characters."),
        tags: z.array(tagSchema).max(5).default([]).describe("Up to 5 tags, for example [\"karachi-foods\", \"pricing\"]."),
      }),
      outputSchema: noteSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, body, tags }) => {
      // Drop repeated tags, so ["a", "a"] is stored once.
      const note = await createNote(env.NOTES, title, body, [...new Set(tags)]);
      // The list of note:// resources just changed.
      notify.resourcesChanged();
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
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const deleted = await deleteNote(env.NOTES, id);
      if (!deleted) return toolError(`No note has the id ${id}, so nothing was deleted. List the notes to check the id.`);
      notify.resourcesChanged();
      return { content: [{ type: "text", text: `Deleted the note ${id}.` }], structuredContent: { id, deleted: true } };
    },
  );

  // ---------- Resources: the APP or USER picks these to attach. ----------

  server.registerResource(
    "note",
    new ResourceTemplate(NOTE_URI_TEMPLATE, {
      // resources/list: every note, so a person can pick one to attach.
      // KV lists at most 1,000 keys per call; 100 is plenty for a picker in this step.
      list: async () => {
        const { notes } = await listNotes(env.NOTES, 100);
        return {
          resources: notes.map((n) => ({
            uri: noteUri(n.id),
            name: n.title,
            // Clients show `title` before `name`. Without it they fall back to
            // the template's title ("Account note") and every note looks the same.
            title: n.title,
            description: n.tags.length ? `Account note, tags: ${n.tags.join(", ")}` : "Account note",
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "Account note",
      description: "One saved account note, as text you can attach to a conversation.",
      mimeType: "text/markdown",
    },
    // resources/read: the note's full text.
    async (uri, variables) => {
      const id = String(variables.id);
      const parsed = z.uuid().safeParse(id);
      const note = parsed.success ? await getNote(env.NOTES, id) : null;
      if (!note) {
        throw new ResourceNotFoundError(uri.href, `No note exists at ${uri.href}. List the resources to see the notes that exist.`);
      }
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: noteAsText(note) }] };
    },
  );

  // ---------- Prompt: the USER picks this, often from a slash menu. ----------

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Asks the model for a short summary of the saved account notes, optionally only those with one tag.",
      argsSchema: z.object({
        tag: tagSchema.optional().describe("Only summarize notes with this tag, for example \"karachi-foods\". Leave empty for all notes."),
      }),
    },
    async ({ tag }) => {
      const scope = tag ? `the account notes tagged "${tag}"` : "all my account notes";
      return {
        description: `Summarize ${scope}`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text:
                `Please summarize ${scope}. ` +
                `Use the list_notes tool${tag ? ` with tag "${tag}"` : ""} to find them (follow nextCursor until there are no more pages), ` +
                "then read each one with get_note or its note:// resource. " +
                "Give me: the main points, any follow-ups with their dates, and which customer each point is about. " +
                "Keep it short, and say so plainly if there are no notes.",
            },
          },
        ],
      };
    },
  );

  return server;
}
