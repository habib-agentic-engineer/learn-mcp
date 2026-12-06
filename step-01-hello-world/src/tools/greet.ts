import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// One Zod schema gives us the TypeScript type, the runtime check and the JSON
// Schema the model reads. Tight limits keep junk (and huge strings) out.
const inputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("The name of the person to greet, for example 'Amina'."),
});

const outputSchema = z.object({ greeting: z.string() });

export function registerGreet(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      // The description is written for the model: what it does and when to use it.
      description:
        "Return a friendly greeting for one person by name. Use this when the user asks to greet, welcome or say hello to someone. It does not tell the time.",
      inputSchema,
      outputSchema,
      // Reads nothing and changes nothing, so clients may call it without asking.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const output = { greeting: `Hello, ${name}! Welcome to Stockroom.` };
      return {
        content: [{ type: "text", text: output.greeting }],
        structuredContent: output,
      };
    },
  );
}
