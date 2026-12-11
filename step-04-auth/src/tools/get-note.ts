import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { noteNotFound } from "../errors";
import type { Identity } from "../identity";
import { getNote, NOTE_ID_PATTERN } from "../notes-store";
import { noteSchema } from "../schemas";

const inputSchema = z.object({
  id: z
    .string()
    .regex(NOTE_ID_PATTERN, "A note id is 12 lowercase hex characters, as returned by list_notes or create_note.")
    .describe("The id of the note, exactly as returned by list_notes or create_note."),
});

export function registerGetNote(server: McpServer, notes: KVNamespace, identity: Identity): void {
  server.registerTool(
    "get_note",
    {
      title: "Get one note",
      description:
        "Return one of your notes in full (title, kind, createdAt and text) by its id. Use this when the user wants to read a specific note. If you do not have the id, call list_notes first. It cannot search by words.",
      inputSchema,
      outputSchema: noteSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await getNote(notes, identity, id);
      if (!note) {
        return noteNotFound(id);
      }
      return {
        content: [{ type: "text", text: `${note.title} (${note.kind}, ${note.createdAt})\n\n${note.text}` }],
        structuredContent: note,
      };
    },
  );
}
