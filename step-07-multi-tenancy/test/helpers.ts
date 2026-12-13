import { env, exports } from "cloudflare:workers";
import { ORG_CLAIM } from "../src/auth";
import { getAuth } from "../src/worker-auth";

// Real users and real signed access tokens, built with the same Better Auth
// code the Worker runs. Nothing about the token check is faked: a wrong
// signature, audience or issuer is rejected exactly as in production.

const RESOURCE = () => `${env.BETTER_AUTH_URL}/mcp`;
const ISSUER = () => `${env.BETTER_AUTH_URL}/api/auth`;

export interface TestUser {
  userId: string;
  orgId: string;
  email: string;
}

let counter = 0;

// Signing up runs the same hook as production, so the user gets a personal
// company and is its admin.
export async function createUser(label = "user"): Promise<TestUser> {
  const auth = getAuth();
  const email = `${label}-${++counter}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const { user } = await auth.api.signUpEmail({
    body: { name: label, email, password: "a-long-test-password-1" },
  });
  const { adapter } = await auth.$context;
  const member = await adapter.findOne<{ organizationId: string }>({
    model: "member",
    where: [{ field: "userId", value: user.id }],
  });
  if (!member) throw new Error("the sign-up hook did not create a company");
  return { userId: user.id, orgId: member.organizationId, email };
}

// Adds an existing user to a company with the given role.
export async function addMember(orgId: string, userId: string, role: "admin" | "member"): Promise<void> {
  const { adapter } = await getAuth().$context;
  await adapter.create({
    model: "member",
    data: { organizationId: orgId, userId, role, createdAt: new Date() },
  });
}

export async function setRole(orgId: string, userId: string, role: "admin" | "member"): Promise<void> {
  const { adapter } = await getAuth().$context;
  await adapter.update({
    model: "member",
    where: [
      { field: "organizationId", value: orgId },
      { field: "userId", value: userId },
    ],
    update: { role },
  });
}

export async function removeMember(orgId: string, userId: string): Promise<void> {
  const { adapter } = await getAuth().$context;
  await adapter.deleteMany({
    model: "member",
    where: [
      { field: "organizationId", value: orgId },
      { field: "userId", value: userId },
    ],
  });
}

// A signed access token. Overrides let a test build a bad one on purpose.
export async function tokenFor(
  user: { userId: string; orgId?: string },
  overrides: { aud?: string; iss?: string; withoutOrg?: boolean } = {},
): Promise<string> {
  const payload: Record<string, unknown> = {
    sub: user.userId,
    aud: overrides.aud ?? RESOURCE(),
    iss: overrides.iss ?? ISSUER(),
    azp: "test-client",
    scope: "openid",
  };
  if (user.orgId && !overrides.withoutOrg) payload[ORG_CLAIM] = user.orgId;
  const { token } = await getAuth().api.signJWT({ body: { payload } });
  return token;
}

export async function bearerFor(user: { userId: string; orgId: string }): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${await tokenFor(user)}` };
}

// One MCP request as a given person, parsed. Pass {userId, orgId} to act as that
// user in that company.
let rpcId = 1000;
export async function rpcAs(
  who: { userId: string; orgId: string },
  method: string,
  params: unknown = {},
  // The token's company can differ from the user's own, to model "connected as".
): Promise<{ status: number; body: any }> {
  const response = await exports.default.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(await bearerFor(who)),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
    }),
  );
  const text = await response.text();
  const data = text.split("\n").find((line) => line.startsWith("data:"));
  let body: unknown = null;
  try {
    body = JSON.parse(data ? data.slice("data:".length).trim() : text);
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

export const callToolAs = (who: { userId: string; orgId: string }, name: string, args: unknown = {}) =>
  rpcAs(who, "tools/call", { name, arguments: args });
