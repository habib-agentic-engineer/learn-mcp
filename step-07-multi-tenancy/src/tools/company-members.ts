import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forbiddenForRole, invalidInput } from "../errors";
import type { MemberDirectory } from "../members";
import type { TenantContext } from "../tenant";

const email = z.email().max(200).describe("The person's email address.");

// list_my_companies, invite_member and remove_member. None takes a company or
// user ID: the company is the token's, and a person is named by email.
export function registerCompanyMembers(server: McpServer, members: MemberDirectory, tenant: TenantContext): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies you belong to and your role in each, and say which one this connection is for. To work in another company, disconnect the server and connect again, choosing that company. No tool can switch.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        companies: z.array(z.object({ name: z.string(), role: z.enum(["admin", "member"]), connected: z.boolean() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const companies = (await members.companiesOf(tenant.userId)).map(({ orgId, name, role }) => ({ name, role, connected: orgId === tenant.orgId }));
      const lines = companies.map((c) => `${c.name} (${c.role})${c.connected ? " <- this connection" : ""}`);
      return {
        content: [{ type: "text", text: `${lines.join("\n")}\nTo work in another company, disconnect and connect again, and choose it.` }],
        structuredContent: { companies },
      };
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite a person to your company by email. Admins only. The server sends NO email: give the returned link to the user to pass on. The person must sign in with that email, and it must be verified, before they can accept. Confirm the email and role with the user first.",
      inputSchema: z.object({ email, role: z.enum(["admin", "member"]).default("member") }),
      outputSchema: z.object({ email: z.string(), role: z.enum(["admin", "member"]), link: z.string(), expiresAt: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (tenant.role !== "admin") return forbiddenForRole("invite_member", "admin", tenant.role);
      const result = await members.invite(tenant.orgId, tenant.userId, input.email.toLowerCase(), input.role);
      if (!result.ok) return invalidInput(result.reason);
      const { ok: _, ...invitation } = result;
      return {
        content: [{ type: "text", text: `Invitation for ${invitation.email} (${invitation.role}), valid until ${invitation.expiresAt}. No email was sent: send them this link: ${invitation.link}` }],
        structuredContent: invitation,
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove a person from your company. Admins only. They lose access on their next call, and any open invitation for them is cancelled. You cannot remove yourself. Confirm with the user first.",
      inputSchema: z.object({ email }),
      outputSchema: z.object({ email: z.string(), removed: z.boolean(), invitationsCancelled: z.number().int() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (tenant.role !== "admin") return forbiddenForRole("remove_member", "admin", tenant.role);
      const result = await members.remove(tenant.orgId, tenant.userId, input.email.toLowerCase());
      if (!result.ok) return invalidInput(result.reason);
      const { ok: _, ...outcome } = result;
      const text = outcome.removed
        ? `Removed ${outcome.email}. They have no access from their next call.`
        : `${outcome.email} was not a member. Cancelled ${outcome.invitationsCancelled} open invitation(s).`;
      return { content: [{ type: "text", text }], structuredContent: outcome };
    },
  );
}
