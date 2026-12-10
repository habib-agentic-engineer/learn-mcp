import { z } from "zod";
import { NOTE_KINDS } from "./notes-store";

// One schema per shape the tools return. Each gives the TypeScript type, the
// runtime check and the JSON Schema the client sees as the tool's outputSchema.
export const noteSummarySchema = z.object({
  id: z.string().describe("The note's id, used with get_note and delete_note."),
  title: z.string(),
  kind: z.enum(NOTE_KINDS),
  createdAt: z.string().describe("When the note was created, ISO 8601 in UTC."),
});

export const noteSchema = noteSummarySchema.extend({
  text: z.string().describe("The full body of the note."),
});
