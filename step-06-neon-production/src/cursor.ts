import { z } from "zod";

// An opaque "where the last page ended". It holds no company: it only narrows a
// query that is already scoped to the caller, so a forged one reveals nothing.
const positionSchema = z.tuple([z.iso.date(), z.string().regex(/^[0-9]{1,15}$/)]);
export type Position = z.infer<typeof positionSchema>;

export const encodeCursor = (date: string, orderId: string): string => btoa(JSON.stringify([date, orderId]));

export function decodeCursor(cursor: string): Position | null {
  try {
    const parsed = positionSchema.safeParse(JSON.parse(atob(cursor)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
