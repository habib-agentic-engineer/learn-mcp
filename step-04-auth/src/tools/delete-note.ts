import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import { noteNotFound } from "../errors";
import type { Identity } from "../identity";
import { deleteNote, NOTE_ID_PATTERN } from "../notes-store";

const inputSchema = z.object({
  id: z
    .string()
    .regex(NOTE_ID_PATTERN, "A note id is 12 lowercase hex characters, as returned by list_notes or create_note.")
    .describe("The id of the note to delete, exactly as returned by list_notes or create_note."),
});

const outputSchema = z.object({
  id: z.string().describe("The id of the note that was deleted."),
  deleted: z.literal(true),
});

export function registerDeleteNote(
  server: McpServer,
  notes: KVNamespace,
  identity: Identity,
  notify: () => ServerNotifier,
): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one of your notes by its id. This cannot be undone. Use it only when the user clearly asks to delete a specific note. If you only have a title, call list_notes first to find the id.",
      inputSchema,
      outputSchema,
      // Removes data for good, so hosts should ask first. Deleting the same id
      // again leaves the same end state, so it is idempotent.
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const deleted = await deleteNote(notes, identity, id);
      if (!deleted) {
        return noteNotFound(id);
      }
      notify().resourcesChanged();
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true as const },
      };
    },
  );
}
