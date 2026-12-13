import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ORG_CLAIM, type Auth } from "./auth";

// Who is calling, as the tools see it. Built once per request, in this order:
//   userId  <- the verified token's "sub"
//   orgId   <- the verified token's company claim (chosen when the user connected)
//   role    <- the member table, read on EVERY request, never from the token
// No tool takes any of these as an argument.

// The verified access-token claims (the JWT payload).
export type Claims = Record<string, unknown>;

export const identitySchema = z.object({
  userId: z.string().min(1),
  orgId: z.string().min(1),
  role: z.enum(["admin", "member"]),
});
export type Identity = z.infer<typeof identitySchema>;
export type Role = Identity["role"];

// Better Auth stores a member's role as text, and several roles are written
// "admin,member". Anyone who is not clearly an admin is a member, so an
// unexpected value can never grant more rights than it should.
export function roleFromMember(stored: string): Role {
  const roles = stored.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

export type IdentityResult = { ok: true; identity: Identity } | { ok: false; reason: string };

export async function resolveIdentity(auth: Auth, claims: Claims): Promise<IdentityResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims[ORG_CLAIM] === "string" ? (claims[ORG_CLAIM] as string) : "";
  if (!userId) return { ok: false, reason: "The token has no user." };
  if (!orgId) {
    return { ok: false, reason: "The token was not issued for a company. Disconnect and connect the server again, and choose a company." };
  }

  // Looked up now, so removing or demoting someone applies on their next call.
  const { adapter } = await auth.$context;
  const member = await adapter.findOne<{ role: string }>({
    model: "member",
    where: [
      { field: "userId", value: userId },
      { field: "organizationId", value: orgId },
    ],
  });
  if (!member) return { ok: false, reason: "You are no longer a member of this company." };
  return { ok: true, identity: { userId, orgId, role: roleFromMember(member.role) } };
}

// The identity travels to the server factory inside AuthInfo.extra. The raw
// token is deliberately NOT passed on, so no tool can log it or forward it
// (the MCP spec forbids token passthrough).
export function toAuthInfo(identity: Identity, claims: Claims): AuthInfo {
  return {
    token: "",
    clientId: typeof claims.azp === "string" ? claims.azp : "",
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
    extra: identity,
  };
}

// Read back in the factory. It fails closed: a request that reached the server
// without a verified identity never gets a server, so it can never get a tool.
export function identityFromAuthInfo(authInfo: AuthInfo | undefined): Identity {
  const parsed = identitySchema.safeParse(authInfo?.extra);
  if (!parsed.success) throw new Error("No verified identity on this request.");
  return parsed.data;
}
