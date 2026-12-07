// Notes storage in Workers KV. The tools, resources and prompt in server.ts
// call these functions and never touch KV directly, so the key layout lives in one place.
//
// From step 4 every note belongs to one user in one company. Every key starts with
// org:<orgId>:user:<userId>:note:, and listing only ever reads that prefix, so a
// user can't see, read or delete anyone else's notes, even with a guessed id.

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

/** Whose notes: always taken from the verified identity, never from tool input. */
export interface Owner {
  orgId: string;
  userId: string;
}

/** The KV prefix for one user's notes in one company. Every key is built from it. */
export function notesPrefix(owner: Owner): string {
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}

function noteKey(owner: Owner, id: string): string {
  return `${notesPrefix(owner)}${id}`;
}

export async function createNote(kv: KVNamespace, owner: Owner, title: string, body: string, tags: string[]): Promise<Note> {
  const note: Note = { id: crypto.randomUUID(), title, body, tags, createdAt: new Date().toISOString() };
  const metadata: NoteMetadata = { title: note.title, tags: note.tags, createdAt: note.createdAt };
  await kv.put(noteKey(owner, note.id), JSON.stringify(note), { metadata });
  return note;
}

export async function getNote(kv: KVNamespace, owner: Owner, id: string): Promise<Note | null> {
  const note = await kv.get<Note>(noteKey(owner, id), "json");
  // Notes saved before tags existed have none.
  return note ? { ...note, tags: note.tags ?? [] } : null;
}

/**
 * One page of notes. With a tag, only that page's notes carrying the tag are
 * returned, so a page can hold fewer than `limit`; nextCursor still moves on.
 */
export async function listNotes(
  kv: KVNamespace,
  owner: Owner,
  limit: number,
  cursor?: string,
  tag?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const prefix = notesPrefix(owner);
  const page = await kv.list<NoteMetadata>({ prefix, limit, cursor });
  const notes = page.keys
    .map((key) => ({
      id: key.name.slice(prefix.length),
      title: key.metadata?.title ?? "(untitled)",
      tags: key.metadata?.tags ?? [],
      createdAt: key.metadata?.createdAt ?? "",
    }))
    .filter((note) => !tag || note.tags.includes(tag));
  return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

// Returns false when there was no such note, so the caller can say so.
export async function deleteNote(kv: KVNamespace, owner: Owner, id: string): Promise<boolean> {
  const key = noteKey(owner, id);
  if ((await kv.get(key)) === null) return false;
  await kv.delete(key);
  return true;
}
