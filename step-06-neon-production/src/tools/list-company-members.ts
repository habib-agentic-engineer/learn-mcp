import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forbiddenForRole } from "../errors";
import type { Identity } from "../identity";
import type { MemberDirectory } from "../members";

const inputSchema = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("How many members to return, from 1 to 100. Defaults to 50."),
});

const outputSchema = z.object({
  members: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      email: z.string(),
      role: z.enum(["admin", "member"]),
    }),
  ),
  total: z.number().int().describe("How many people belong to the company in all."),
  truncated: z.boolean().describe("True when total is more than the members returned: raise limit to see more."),
});

// Admin only. It is registered for everyone on purpose: hiding a tool from a
// list is not protection (anyone who knows the name can still call it), so the
// check happens here, on every call, against the role read for this request.
export function registerListCompanyMembers(server: McpServer, members: MemberDirectory, identity: Identity): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in your own company with their name, email and role (admin or member). Only company admins may use it: a member gets a 403-style error that says so. It always lists the company you connected as, and cannot list any other company.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit }) => {
      if (identity.role !== "admin") return forbiddenForRole("list_company_members", "admin", identity.role);
      const { members: list, total } = await members.list(identity.orgId, limit);
      const lines = list.map((m) => `${m.name} <${m.email}> (${m.role})`);
      const truncated = total > list.length;
      return {
        content: [
          {
            type: "text",
            text:
              `${list.length} of ${total} member(s):\n${lines.join("\n")}` +
              (truncated ? `\nMore members exist: call again with a larger limit (up to 100).` : ""),
          },
        ],
        structuredContent: { members: list, total, truncated },
      };
    },
  );
}
