import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { createMemberDirectory } from "./members";
import { tenantFromAuthInfo, resolveTenant, toAuthInfo } from "./tenant";
import { pageFor } from "./pages";
import { createServer } from "./server";
import { databaseFor, lookupPlacement } from "./tenant-router";
import { getAuth } from "./worker-auth";

// Created once, when the Worker starts. It holds no request data: it only
// remembers the factory, and calls it again for each incoming request.
// The factory does not receive env, so it reads the binding from
// cloudflare:workers at call time (once per request, never cached).
//
// The factory receives the verified caller in ctx.authInfo, put there by
// handleMcp below. tenantFromAuthInfo fails closed: no tenant, no server.
const handler: StatelessMcpHandler = createMcpHandler((ctx) => {
  const tenant = tenantFromAuthInfo(ctx.authInfo);
  // The router picks the database here, so no tool ever chooses one.
  return createServer(databaseFor(env, tenant), createMemberDirectory(getAuth, env.BETTER_AUTH_URL), tenant, env.SETTINGS_CACHE);
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Every /mcp request must carry a token that Better Auth issued for THIS
// server. requireMcpAuth checks the signature, issuer, audience and expiry, and
// answers 401 with a WWW-Authenticate header that points at the protected-
// resource metadata, which is how Claude and ChatGPT learn where to sign in.
async function handleMcp(request: Request, ctx: ExecutionContext): Promise<Response> {
  // A browser's CORS preflight never carries a token, so the handler answers it.
  if (request.method === "OPTIONS") return handler(request, env, ctx);

  const auth = getAuth();
  const protectedMcp = requireMcpAuth(
    auth,
    async (verified, claims) => {
      const result = await resolveTenant(auth, claims, (orgId) => lookupPlacement(env.HYPERDRIVE.connectionString, orgId));
      // 403, not 401: the token is genuine, but this person may not use it now.
      if (!result.ok) return json(403, { error: "forbidden", error_description: result.reason });
      return handler.fetch(verified, { authInfo: toAuthInfo(result.tenant, claims) });
    },
    { resource: `${env.BETTER_AUTH_URL}/mcp` },
  );
  return protectedMcp(request);
}

export default {
  fetch(request, _env, ctx) {
    const { pathname } = new URL(request.url);

    // Better Auth serves its own endpoints and, through the mcp() plugin, the
    // discovery documents clients look for (authorization server metadata,
    // OpenID configuration and protected-resource metadata).
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return getAuth().handler(request);
    }
    if (request.method === "GET") {
      const page = pageFor(pathname);
      if (page) return page;
    }
    if (pathname === "/mcp") return handleMcp(request, ctx);
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
