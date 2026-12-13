import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { requireSecret } from "../src/auth";
import { addMember, bearerFor, createUser, removeMember, tokenFor } from "./helpers";

// A bare tools/list call: the smallest request that must be answered only for
// someone who is signed in.
const listTools = (headers: Record<string, string> = {}) =>
  exports.default.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );

describe("protecting /mcp", () => {
  it("answers 401 with discovery info when there is no token", async () => {
    const response = await listTools();
    expect(response.status).toBe(401);
    // This header is how Claude and ChatGPT find out where to sign in.
    const challenge = response.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer/);
    expect(challenge).toContain("resource_metadata=");
    expect(challenge).toContain("/.well-known/oauth-protected-resource/mcp");
  });

  it("rejects a token that is not a real signed token", async () => {
    const response = await listTools({ Authorization: "Bearer not-a-token" });
    expect(response.status).toBe(401);
  });

  it("rejects a genuine token that was issued for a different server", async () => {
    const user = await createUser("audience");
    const token = await tokenFor(user, { aud: "https://some-other-server.example/mcp" });
    const response = await listTools({ Authorization: `Bearer ${token}` });
    expect(response.status).toBe(401);
  });

  it("rejects a genuine token from a different issuer", async () => {
    const user = await createUser("issuer");
    const token = await tokenFor(user, { iss: "https://evil.example/api/auth" });
    const response = await listTools({ Authorization: `Bearer ${token}` });
    expect(response.status).toBe(401);
  });

  it("serves a signed-in member of the company", async () => {
    const user = await createUser("ok");
    const response = await listTools(await bearerFor(user));
    expect(response.status).toBe(200);
  });

  it("refuses a token that was not issued for a company", async () => {
    const user = await createUser("nocompany");
    const token = await tokenFor(user, { withoutOrg: true });
    const response = await listTools({ Authorization: `Bearer ${token}` });
    expect(response.status).toBe(403);
  });

  it("refuses a token for a company the user does not belong to", async () => {
    const mine = await createUser("mine");
    const other = await createUser("other");
    // A genuine token for `mine`, but claiming `other`'s company.
    const token = await tokenFor({ userId: mine.userId, orgId: other.orgId });
    const response = await listTools({ Authorization: `Bearer ${token}` });
    expect(response.status).toBe(403);
  });

  it("stops serving a user the moment they are removed from the company", async () => {
    const admin = await createUser("boss");
    const staff = await createUser("staff");
    await addMember(admin.orgId, staff.userId, "member");
    const headers = await bearerFor({ ...staff, orgId: admin.orgId });

    expect((await listTools(headers)).status).toBe(200);
    await removeMember(admin.orgId, staff.userId);
    // Same token, still unexpired: the membership check is what refuses it.
    expect((await listTools(headers)).status).toBe(403);
  });
});

describe("the pages and discovery", () => {
  it("serves the sign-in page with a script nonce and no framing", async () => {
    const response = await exports.default.fetch(new Request("http://localhost/sign-in", { headers: { Host: "localhost" } }));
    expect(response.status).toBe(200);
    const csp = response.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/script-src 'nonce-/);
  });

  it("publishes the protected-resource metadata for /mcp", async () => {
    const response = await exports.default.fetch(
      new Request("http://localhost/.well-known/oauth-protected-resource/mcp", { headers: { Host: "localhost" } }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { resource: string; authorization_servers: string[] };
    expect(body.resource).toBe("http://localhost/mcp");
    expect(body.authorization_servers).toEqual(["http://localhost/api/auth"]);
  });
});

describe("older clients that still send initialize", () => {
  // Some MCP clients have not moved to the 2026-07-28 protocol yet and open with
  // an initialize call. The caller's tenant context must reach the server on that path
  // too, otherwise the server would refuse them (it fails closed).
  it("serves a signed-in user on the legacy path", async () => {
    const user = await createUser("legacy");
    const response = await exports.default.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          Host: "localhost",
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(await bearerFor(user)),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old-client", version: "1" } },
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("learn-mcp-step-07");
  });
});

describe("refusing to run without a real secret", () => {
  it("rejects a missing, short or published-default secret", () => {
    expect(() => requireSecret(undefined)).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => requireSecret("")).toThrow();
    expect(() => requireSecret("too-short")).toThrow();
    expect(() => requireSecret("better-auth-secret-12345678901234567890")).toThrow();
  });

  it("accepts a long random secret", () => {
    const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    expect(requireSecret(secret)).toBe(secret);
  });
});
