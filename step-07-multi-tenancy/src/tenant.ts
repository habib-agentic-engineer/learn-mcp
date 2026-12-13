import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ORG_CLAIM, type Auth } from "./auth";

// The tenant module: the one place that decides who is calling and for which
// company. It runs once per request and the result is handed to every tool,
// resource and prompt:
//   userId     <- the verified token's "sub"
//   orgId      <- the verified token's company claim (chosen when the user
//                 connected; a token speaks for one company all its life)
//   role       <- the member table, read on EVERY request, never from the token
//   tier       <- which kind of isolation the company has
//   requestId  <- a new random id, to tie log lines and later messages together
// No tool takes a company or user ID as an argument.
//
// MEMBERSHIP decides which company's data a call may touch. The ROLE decides
// what the call may do there.

// The verified access-token claims (the JWT payload).
export type Claims = Record<string, unknown>;

export const tenantSchema = z.object({
  userId: z.string().min(1),
  orgId: z.string().min(1),
  role: z.enum(["admin", "member"]),
  tier: z.enum(["shared", "enterprise"]),
  // Which Hyperdrive binding holds an enterprise company's database. Read only
  // by the tenant router.
  databaseBinding: z.string().nullable(),
  requestId: z.uuid(),
});
export type TenantContext = z.infer<typeof tenantSchema>;
export type Role = TenantContext["role"];

// Better Auth stores a member's role as text, and several roles are written
// "admin,member". Anyone who is not clearly an admin is a member, so an
// unexpected value can never grant more rights than it should.
export function roleFromMember(stored: string): Role {
  const roles = stored.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

export type TenantResult = { ok: true; tenant: TenantContext } | { ok: false; reason: string };

export async function resolveTenant(
  auth: Auth,
  claims: Claims,
  lookupPlacement: (orgId: string) => Promise<Pick<TenantContext, "tier" | "databaseBinding">>,
): Promise<TenantResult> {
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
  // Only after membership: a stranger learns nothing about a company's tier.
  const placement = await lookupPlacement(orgId);
  return { ok: true, tenant: { userId, orgId, role: roleFromMember(member.role), ...placement, requestId: crypto.randomUUID() } };
}

// The tenant context travels to the server factory inside AuthInfo.extra. The raw
// token is deliberately NOT passed on, so no tool can log it or forward it
// (the MCP spec forbids token passthrough).
export function toAuthInfo(tenant: TenantContext, claims: Claims): AuthInfo {
  return {
    token: "",
    clientId: typeof claims.azp === "string" ? claims.azp : "",
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
    extra: tenant,
  };
}

// Read back in the factory. It fails closed: a request that reached the server
// without a verified tenant context never gets a server, so it can never get a tool.
export function tenantFromAuthInfo(authInfo: AuthInfo | undefined): TenantContext {
  const parsed = tenantSchema.safeParse(authInfo?.extra);
  if (!parsed.success) throw new Error("No verified tenant context on this request.");
  return parsed.data;
}

// ---------------------------------------------------------------- names
// Everything the server stores or sends is named after the company, built here
// so no caller can forget it.

// A ":" inside a part could make two different names read the same
// ("a:b" + "c" and "a" + "b:c"), so it is refused.
function namePart(part: string): string {
  if (part === "" || part.includes(":")) throw new Error(`Not a valid name part: ${JSON.stringify(part)}`);
  return part;
}

/** A Workers KV key: tenantKey(ctx, "settings") is "org:<orgId>:settings". */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: [string, ...string[]]): string {
  return ["org", ...[ctx.orgId, ...parts].map(namePart)].join(":");
}

/** A Durable Object name for one person in one company (step 11). */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return tenantKey(ctx, "user", ctx.userId);
}

// Carried by every queue message, Workflow run, task and event. It says who the
// work is for, and nothing about what they may do: the handler re-checks
// membership and role before it touches data, because both can change while the
// work waits.
export const tenantEnvelopeSchema = z.strictObject({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.uuid(),
});
export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

export function toEnvelope({ orgId, userId, requestId }: TenantContext): TenantEnvelope {
  return { orgId, userId, requestId };
}
