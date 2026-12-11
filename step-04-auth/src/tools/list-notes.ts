import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../identity";
import { listNotes } from "../notes-store";
import { noteSummarySchema } from "../schemas";

const outputSchema = z.object({
  notes: z.array(noteSummarySchema),
  nextCursor: z.string().nullable().describe("Pass this as cursor to get the next page. Null when there are no more notes."),
});

const inputSchema = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("How many notes to return in this page, from 1 to 50. Defaults to 20."),
  cursor: z
    .string()
    .max(512)
    .optional()
    .describe("The nextCursor from the previous list_notes call, to get the next page. Leave out for the first page."),
});

export function registerListNotes(server: McpServer, notes: KVNamespace, identity: Identity): void {
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List your saved account notes (only yours, in your company) as short summaries (id, title, kind, createdAt), one page at a time. Use this to find a note or to see what exists. It does not return note text: call get_note with an id for that. The order is not guaranteed, and a note saved in the last minute may not appear yet. If nextCursor is not null, call again with it for more.",
      inputSchema,
      outputSchema,
      // Only reads KV: hosts may run it without asking.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      const page = await listNotes(notes, identity, { limit, cursor });
      // The text repeats the ids, because not every host reads structuredContent.
      const lines = page.notes.map((n) => `${n.id}  ${n.title} (${n.kind})`);
      const summary =
        page.notes.length === 0
          ? cursor
            ? "No notes after this cursor. If the cursor did not come from a list_notes call, call list_notes again without one."
            : "No notes found. Use create_note to save one."
          : `${page.notes.length} note(s):\n${lines.join("\n")}` +
            (page.nextCursor ? `\nMore notes exist: call list_notes again with cursor "${page.nextCursor}".` : "");
      return { content: [{ type: "text", text: summary }], structuredContent: page };
    },
  );
}
