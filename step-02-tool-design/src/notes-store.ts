// All the KV reads and writes for notes live here, so the tools stay thin and
// there is one place that knows how a note is stored.
//
// Why KV and not a Map: Cloudflare may run many copies of this Worker, and a
// copy can be stopped at any time. A note kept in one copy's memory would be
// missing when another copy answers the next call. KV is shared by every copy.
//
// KV is eventually consistent: a write can take up to about a minute to show up
// in other locations. That is fine for notes, and the tool descriptions say so.

export const NOTE_KINDS = ["call", "meeting", "follow_up", "general"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

// What list_notes shows. It is stored as KV metadata (1 KB limit) so a list
// call needs no extra read per note, and never loads the full text.
export interface NoteSummary {
  id: string;
  title: string;
  kind: NoteKind;
  createdAt: string;
}

export interface Note extends NoteSummary {
  text: string;
}

type NoteMetadata = Omit<NoteSummary, "id">;

const KEY_PREFIX = "note:";
const keyFor = (id: string) => `${KEY_PREFIX}${id}`;

// 12 lowercase hex characters. The tools validate IDs against this shape.
export const NOTE_ID_PATTERN = /^[a-f0-9]{12}$/;
const newId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);

export async function createNote(
  kv: KVNamespace,
  input: { title: string; text: string; kind: NoteKind },
): Promise<Note> {
  const note: Note = {
    id: newId(),
    title: input.title,
    kind: input.kind,
    createdAt: new Date().toISOString(),
    text: input.text,
  };
  const metadata: NoteMetadata = {
    title: note.title,
    kind: note.kind,
    createdAt: note.createdAt,
  };
  await kv.put(keyFor(note.id), JSON.stringify(note), { metadata });
  return note;
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  return kv.get<Note>(keyFor(id), "json");
}

export async function listNotes(
  kv: KVNamespace,
  options: { limit: number; cursor?: string },
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await kv.list<NoteMetadata>({
    prefix: KEY_PREFIX,
    limit: options.limit,
    cursor: options.cursor,
  });
  const notes = page.keys.flatMap((key) =>
    key.metadata ? [{ id: key.name.slice(KEY_PREFIX.length), ...key.metadata }] : [],
  );
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

// Returns false when there was nothing to delete, so the tool can say so.
export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const existing = await kv.get(keyFor(id));
  if (existing === null) return false;
  await kv.delete(keyFor(id));
  return true;
}
