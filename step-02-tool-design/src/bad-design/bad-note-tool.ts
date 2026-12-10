// A DELIBERATELY BAD tool, kept only to compare with the real ones in COMPARISON.md.
//
// It is never imported by server.ts, so it is never registered and never
// reaches a client. It lives under src/ only so the typechecker keeps it honest.
// Do not copy any of this.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { deleteNote, getNote, listNotes } from "../notes-store";

export function registerBadNoteTool(server: McpServer, notes: KVNamespace): void {
  server.registerTool(
    // Bad name: says nothing about what it does, so a model searching its tools
    // for "delete a note" will not find it.
    "note",
    {
      // Bad: no description at all, so the model has nothing to decide with.
      // Bad: no annotations, so a host must assume this tool can destroy data.
      // Bad: no outputSchema, so nothing downstream can rely on the result.
      inputSchema: z.object({
        // Bad: any string is accepted, and nothing says which actions exist.
        action: z.string(),
        // Bad: optional with no hint about when it is needed, and no format.
        id: z.string().optional(),
        // Bad: an untyped bag that the model has to guess at.
        options: z.any().optional(),
      }),
    },
    async ({ action, id }) => {
      // Bad: one tool that reads AND deletes, so one set of hints can never be right for both.
      if (action === "list") {
        const page = await listNotes(notes, { limit: 1000 });
        return { content: [{ type: "text", text: JSON.stringify(page) }] };
      }
      if (action === "get") {
        // Bad: throws, so the model sees a generic failure and no next step.
        if (!id) throw new Error("bad request");
        return { content: [{ type: "text", text: JSON.stringify(await getNote(notes, id)) }] };
      }
      if (action === "delete") {
        if (!id) throw new Error("bad request");
        await deleteNote(notes, id);
        // Bad: a bare "ok", even when there was nothing to delete.
        return { content: [{ type: "text", text: "ok" }] };
      }
      throw new Error("bad request");
    },
  );
}
