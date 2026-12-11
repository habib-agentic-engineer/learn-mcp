import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../identity";
import { createNote, NOTE_KINDS } from "../notes-store";
import { noteSummarySchema } from "../schemas";

const inputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe("A short title for the note, for example 'Karachi Foods: price list'."),
  text: z
    .string()
    .trim()
    .min(1)
    .max(5000)
    .describe("The body of the note, up to 5000 characters."),
  kind: z
    .enum(NOTE_KINDS)
    .default("general")
    .describe("What the note records: 'call', 'meeting', 'follow_up' (something to do later) or 'general'. Defaults to 'general'."),
});

export function registerCreateNote(
  server: McpServer,
  notes: KVNamespace,
  identity: Identity,
  notify: () => ServerNotifier,
): void {
  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a new account note under your own name, for example what a customer asked for on a call. Returns the new note, including its id. Every call creates a new note, so do not call it twice for the same text. It cannot edit an existing note.",
      inputSchema,
      outputSchema: noteSummarySchema,
      // Writes, but never overwrites or removes anything. Calling it twice
      // makes two notes, so it is not idempotent.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, text, kind }) => {
      const { id, kind: savedKind, createdAt } = await createNote(notes, identity, { title, text, kind });
      // Tells clients listening on subscriptions/listen that the note:// list changed.
      notify().resourcesChanged();
      return {
        content: [{ type: "text", text: `Created note ${id}: ${title}` }],
        structuredContent: { id, title, kind: savedKind, createdAt },
      };
    },
  );
}
