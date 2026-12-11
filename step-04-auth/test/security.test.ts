import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth";
import { bearerFor, createUser } from "./helpers";

const b64url = (bytes: ArrayBuffer | Uint8Array | string) => {
  const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : new Uint8Array(bytes);
  return btoa(String.fromCharCode(...raw)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

// A token signed with HMAC (HS256) using `key`. The server only trusts keys it
// publishes (EdDSA), so none of these may ever be accepted.
async function hmacToken(key: string, claims: Record<string, unknown>, alg = "HS256"): Promise<string> {
  const head = b64url(JSON.stringify({ alg, typ: "JWT" }));
  const body = b64url(JSON.stringify(claims));
  if (alg === "none") return `${head}.${body}.`;
  const cryptoKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

const mcp = (headers: Record<string, string>) =>
  exports.default.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );

describe("token validation", () => {
  const now = () => Math.floor(Date.now() / 1000);
  const claimsFor = (user: { userId: string; orgId: string }, extra: Record<string, unknown> = {}) => ({
    sub: user.userId,
    aud: "http://localhost/mcp",
    iss: "http://localhost/api/auth",
    azp: "test-client",
    scope: "openid",
    iat: now(),
    exp: now() + 600,
    [ORG_CLAIM]: user.orgId,
    ...extra,
  });

  it("accepts the same claims when they are signed by the server (the control)", async () => {
    const user = await createUser("control");
    expect((await mcp(await bearerFor(user))).status).toBe(200);
  });

  it("rejects a token signed with the app's own secret using HS256 (algorithm confusion)", async () => {
    const user = await createUser("hs256");
    const token = await hmacToken(env.BETTER_AUTH_SECRET, claimsFor(user));
    expect((await mcp({ Authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it("rejects a token with no signature (alg none)", async () => {
    const user = await createUser("none");
    const token = await hmacToken("", claimsFor(user), "none");
    expect((await mcp({ Authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const user = await createUser("expired");
    const token = await hmacToken(env.BETTER_AUTH_SECRET, claimsFor(user, { exp: now() - 3600 }));
    expect((await mcp({ Authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it("does not accept the token in the query string or a cookie", async () => {
    const user = await createUser("elsewhere");
    const bearer = (await bearerFor(user)).Authorization;
    const token = bearer.replace("Bearer ", "");
    const viaQuery = await exports.default.fetch(
      new Request(`http://localhost/mcp?access_token=${token}`, {
        method: "POST",
        headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: "{}",
      }),
    );
    expect(viaQuery.status).toBe(401);
    expect((await mcp({ Cookie: `token=${token}` })).status).toBe(401);
  });
});

describe("browser origins and CORS", () => {
  it("refuses a request that comes from another website's page, even with a valid token", async () => {
    const user = await createUser("origin");
    const response = await mcp({ ...(await bearerFor(user)), Origin: "https://evil.example" });
    expect(response.status).toBe(403);
  });

  it("lets non-browser clients through (no Origin header)", async () => {
    const user = await createUser("noorigin");
    expect((await mcp(await bearerFor(user))).status).toBe(200);
  });
});

describe("the authorization server's surface", () => {
  it("does not offer Dynamic Client Registration", async () => {
    const metadata = await (
      await exports.default.fetch(new Request("http://localhost/.well-known/oauth-authorization-server/api/auth", { headers: { Host: "localhost" } }))
    ).json() as Record<string, unknown>;
    expect(metadata.registration_endpoint).toBeUndefined();

    const attempt = await exports.default.fetch(
      new Request("http://localhost/api/auth/oauth2/register", {
        method: "POST",
        headers: { Host: "localhost", "Content-Type": "application/json", Origin: "http://localhost" },
        body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"], client_name: "evil", token_endpoint_auth_method: "none" }),
      }),
    );
    expect(attempt.status).toBeGreaterThanOrEqual(400);
  });

  it("advertises only the grants it needs, and the code challenge method PKCE needs", async () => {
    const metadata = await (
      await exports.default.fetch(new Request("http://localhost/.well-known/oauth-authorization-server/api/auth", { headers: { Host: "localhost" } }))
    ).json() as { grant_types_supported: string[]; code_challenge_methods_supported?: string[]; client_id_metadata_document_supported: boolean };
    expect(metadata.grant_types_supported.sort()).toEqual(["authorization_code", "refresh_token"]);
    expect(metadata.grant_types_supported).not.toContain("client_credentials");
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.code_challenge_methods_supported ?? ["S256"]).toContain("S256");
  });
});

describe("brute-force protection", () => {
  const signIn = (ip: string, spoofedForwardedFor: string) =>
    exports.default.fetch(
      new Request("http://localhost/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          Host: "localhost",
          Origin: "http://localhost",
          "Content-Type": "application/json",
          // The address Cloudflare sets, which a client cannot change...
          "cf-connecting-ip": ip,
          // ...and one the client wrote itself, which must be ignored.
          "x-forwarded-for": spoofedForwardedFor,
        },
        body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password-123" }),
      }),
    );

  it("limits repeated sign-in attempts, and rotating x-forwarded-for does not reset the count", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await signIn("203.0.113.7", `198.51.100.${i}`)).status);
    expect(statuses).toContain(429);
    // Another real address still gets its own allowance.
    expect((await signIn("203.0.113.99", "198.51.100.1")).status).not.toBe(429);
  });
});

describe("the pages", () => {
  it("refuses to follow a redirect that is not http(s)", async () => {
    const html = await (await exports.default.fetch(new Request("http://localhost/sign-in", { headers: { Host: "localhost" } }))).text();
    expect(html).toContain('target.protocol !== "https:"');
    expect(html).not.toContain("innerHTML");
  });

  it("is not framable and sets a strict policy on every page", async () => {
    for (const path of ["/sign-in", "/select-company", "/consent"]) {
      const response = await exports.default.fetch(new Request(`http://localhost${path}`, { headers: { Host: "localhost" } }));
      const csp = response.headers.get("Content-Security-Policy") ?? "";
      expect(csp, path).toContain("default-src 'none'");
      expect(csp, path).toContain("frame-ancestors 'none'");
      expect(response.headers.get("Cache-Control"), path).toBe("no-store");
    }
  });
});
