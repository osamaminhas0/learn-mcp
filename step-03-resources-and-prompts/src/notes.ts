// Notes storage in Workers KV. The tools, resources and prompt in server.ts
// call these functions and never touch KV directly, so the key layout lives in one place.

export interface Note {
  id: string;
  title: string;
  body: string;
  tags: string[];
  createdAt: string; // ISO 8601, UTC
}

export interface NoteSummary {
  id: string;
  title: string;
  tags: string[];
  createdAt: string;
}

// What we keep beside each key, so listing can show titles and filter by tag
// without reading every note (KV returns metadata with the key list).
interface NoteMetadata {
  title: string;
  tags: string[];
  createdAt: string;
}

const PREFIX = "note:";

// Every KV key is built here. In step 4 each company gets its own prefix
// (org:<orgId>:...), and this is the only function that has to change.
function noteKey(id: string): string {
  return `${PREFIX}${id}`;
}

export async function createNote(kv: KVNamespace, title: string, body: string, tags: string[]): Promise<Note> {
  const note: Note = { id: crypto.randomUUID(), title, body, tags, createdAt: new Date().toISOString() };
  const metadata: NoteMetadata = { title: note.title, tags: note.tags, createdAt: note.createdAt };
  await kv.put(noteKey(note.id), JSON.stringify(note), { metadata });
  return note;
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const note = await kv.get<Note>(noteKey(id), "json");
  // Notes saved before tags existed have none.
  return note ? { ...note, tags: note.tags ?? [] } : null;
}

/**
 * One page of notes. With a tag, only that page's notes carrying the tag are
 * returned, so a page can hold fewer than `limit`; nextCursor still moves on.
 */
export async function listNotes(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
  tag?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const page = await kv.list<NoteMetadata>({ prefix: PREFIX, limit, cursor });
  const notes = page.keys
    .map((key) => ({
      id: key.name.slice(PREFIX.length),
      title: key.metadata?.title ?? "(untitled)",
      tags: key.metadata?.tags ?? [],
      createdAt: key.metadata?.createdAt ?? "",
    }))
    .filter((note) => !tag || note.tags.includes(tag));
  return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

// Returns false when there was no such note, so the caller can say so.
export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const key = noteKey(id);
  if ((await kv.get(key)) === null) return false;
  await kv.delete(key);
  return true;
}
