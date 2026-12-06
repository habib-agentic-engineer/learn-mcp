import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const inputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "IANA time zone name, for example 'Asia/Karachi' or 'America/New_York'. Defaults to 'UTC'.",
    ),
});

const outputSchema = z.object({
  timezone: z.string(),
  iso: z.string().describe("The current instant in UTC, ISO 8601."),
  local: z.string().describe("The current date and time in the requested time zone."),
});

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time, optionally in a given IANA time zone (for example 'Asia/Karachi' for Lahore). Use this whenever the user asks what time or date it is. It does not greet anyone.",
      inputSchema,
      outputSchema,
      // Reads the clock only, and never touches anything outside this server.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone = "UTC" }) => {
      const now = new Date();
      let local: string;
      try {
        // Intl throws a RangeError for a name it does not know.
        local = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch (error) {
        // Anything other than an unknown zone is a real bug: let it surface.
        if (!(error instanceof RangeError)) throw error;
        // A recoverable error: tell the model what to try next.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone '${timezone}'. Use an IANA name such as 'Asia/Karachi' or 'Europe/London', or leave it out for UTC.`,
            },
          ],
        };
      }

      const output = { timezone, iso: now.toISOString(), local };
      return {
        content: [{ type: "text", text: `${local} (${timezone})` }],
        structuredContent: output,
      };
    },
  );
}
