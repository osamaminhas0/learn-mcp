// Notes storage in Workers KV. The tools in server.ts call these functions and
// never touch KV directly, so the key layout lives in one place.

export interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: string; // ISO 8601, UTC
}

// What we keep beside each key, so list_notes can show titles without
// reading every note (KV returns metadata with the key list).
interface NoteMetadata {
  title: string;
  createdAt: string;
}

const PREFIX = "note:";

// Every KV key is built here. In step 4 each company gets its own prefix
// (org:<orgId>:...), and this is the only function that has to change.
function noteKey(id: string): string {
  return `${PREFIX}${id}`;
}

export async function createNote(kv: KVNamespace, title: string, body: string): Promise<Note> {
  const note: Note = { id: crypto.randomUUID(), title, body, createdAt: new Date().toISOString() };
  const metadata: NoteMetadata = { title: note.title, createdAt: note.createdAt };
  await kv.put(noteKey(note.id), JSON.stringify(note), { metadata });
  return note;
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  return kv.get<Note>(noteKey(id), "json");
}

export async function listNotes(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
): Promise<{ notes: Array<{ id: string; title: string; createdAt: string }>; nextCursor?: string }> {
  const page = await kv.list<NoteMetadata>({ prefix: PREFIX, limit, cursor });
  const notes = page.keys.map((key) => ({
    id: key.name.slice(PREFIX.length),
    title: key.metadata?.title ?? "(untitled)",
    createdAt: key.metadata?.createdAt ?? "",
  }));
  return { notes, nextCursor: page.list_complete ? undefined : page.cursor };
}

// Returns false when there was no such note, so the tool can say so.
export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const key = noteKey(id);
  if ((await kv.get(key)) === null) return false;
  await kv.delete(key);
  return true;
}
