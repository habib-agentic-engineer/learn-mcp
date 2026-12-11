// All the KV reads and writes for notes live here, so the tools stay thin and
// there is one place that knows how a note is stored.
//
// Why KV and not a Map: Cloudflare may run many copies of this Worker, and a
// copy can be stopped at any time. A note kept in one copy's memory would be
// missing when another copy answers the next call. KV is shared by every copy.
//
// KV is eventually consistent: a write can take up to about a minute to show up
// in other locations. That is fine for notes, and the tool descriptions say so.
//
// Whose notes: since step 4 every note belongs to one user inside one company,
// and the key says so: org:<orgId>:user:<userId>:note:<noteId>. Every function
// below takes the owner and builds its keys from it, so there is no way to read,
// list or delete a note without naming whose it is. The owner comes from the
// verified token (see identity.ts), never from a tool argument.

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

// Who a note belongs to. Both parts come from the verified identity.
export interface NoteOwner {
  orgId: string;
  userId: string;
}

// ":" separates the parts of a key, so a part containing one could make two
// different owners share a key prefix. Better Auth ids never contain it, and
// this check makes sure a surprising id fails loudly instead of leaking quietly.
const KEY_PART = /^[A-Za-z0-9_-]+$/;
function assertKeyPart(name: string, value: string): void {
  if (!KEY_PART.test(value)) throw new Error(`Refusing to build a notes key: ${name} is not a safe id.`);
}

export function ownerPrefix(owner: NoteOwner): string {
  assertKeyPart("orgId", owner.orgId);
  assertKeyPart("userId", owner.userId);
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}
const keyFor = (owner: NoteOwner, id: string) => `${ownerPrefix(owner)}${id}`;

// 12 lowercase hex characters. The tools validate IDs against this shape.
export const NOTE_ID_PATTERN = /^[a-f0-9]{12}$/;
const newId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);

export async function createNote(
  kv: KVNamespace,
  owner: NoteOwner,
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
  await kv.put(keyFor(owner, note.id), JSON.stringify(note), { metadata });
  return note;
}

export async function getNote(kv: KVNamespace, owner: NoteOwner, id: string): Promise<Note | null> {
  return kv.get<Note>(keyFor(owner, id), "json");
}

export async function listNotes(
  kv: KVNamespace,
  owner: NoteOwner,
  options: { limit: number; cursor?: string },
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const prefix = ownerPrefix(owner);
  const page = await kv.list<NoteMetadata>({
    prefix,
    limit: options.limit,
    cursor: options.cursor,
  });
  const notes = page.keys.flatMap((key) =>
    key.metadata ? [{ id: key.name.slice(prefix.length), ...key.metadata }] : [],
  );
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

// Returns false when there was nothing to delete, so the tool can say so.
export async function deleteNote(kv: KVNamespace, owner: NoteOwner, id: string): Promise<boolean> {
  const key = keyFor(owner, id);
  const existing = await kv.get(key);
  if (existing === null) return false;
  await kv.delete(key);
  return true;
}
