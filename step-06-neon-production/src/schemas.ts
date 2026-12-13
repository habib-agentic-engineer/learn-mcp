import { z } from "zod";
import { MONTH_PATTERN } from "./sales-questions";

// Shapes shared by more than one tool. Each gives the TypeScript type, the
// runtime check and the JSON Schema the client sees.

// A cell of a result row. Money and counts are numbers, names and dates are text.
export const cellSchema = z.union([z.string(), z.number(), z.null()]);
export const rowSchema = z.record(z.string(), cellSchema);
export type Row = z.infer<typeof rowSchema>;

export const monthSchema = z
  .string()
  .regex(MONTH_PATTERN, "Use the form YYYY-MM, for example 2025-03.")
  .describe("Only this month, written YYYY-MM (for example 2025-03). Leave out for the whole year.");

// Text for hosts that do not read structuredContent: a header, then one line per row.
export function rowsAsText(rows: Row[], max = 25): string {
  return rows
    .slice(0, max)
    .map((row) => Object.entries(row).map(([key, value]) => `${key}: ${value ?? "none"}`).join(" | "))
    .join("\n");
}
