import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource, isClientMetadataHostAllowed } from "../src/cimd-fetch";

afterEach(() => vi.restoreAllMocks());

// Stands in for the network: whatever the "client's server" answers.
function mockClientServer(respond: () => Response) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () => respond());
}

const CLIENT_ID = "https://chatgpt.com/oauth/client.json";

describe("the CIMD fetcher never follows a redirect", () => {
  // Following a redirect would let a client's metadata URL bounce our server to
  // an address the client picked. The fetcher hands the 3xx back untouched and
  // the plugin turns it into a refusal.
  it.each([301, 302, 303, 307, 308])("hands a %i back instead of following it", async (status) => {
    const spy = mockClientServer(() => new Response(null, { status, headers: { Location: "http://169.254.169.254/" } }));
    const response = await fetchClientMetadataResource(CLIENT_ID);
    expect(response.status).toBe(status);
    expect(spy).toHaveBeenCalledTimes(1); // one request, no second hop
    expect((spy.mock.calls[0][1] as RequestInit).redirect).toBe("manual");
  });

  it("lets a 304 Not Modified through, because the plugin revalidates its cache with If-None-Match", async () => {
    mockClientServer(() => new Response(null, { status: 304 }));
    const response = await fetchClientMetadataResource(CLIENT_ID, { headers: { "If-None-Match": '"abc"' } });
    expect(response.status).toBe(304);
  });

  it("forces manual redirects even when the caller asks to follow them", async () => {
    const spy = mockClientServer(() => new Response("{}", { status: 200 }));
    await fetchClientMetadataResource(CLIENT_ID, { redirect: "follow" });
    expect((spy.mock.calls[0][1] as RequestInit).redirect).toBe("manual");
  });
});

describe("the CIMD fetcher refuses addresses it should never call", () => {
  it.each([
    ["plain http", "http://chatgpt.com/oauth/client.json"],
    ["credentials in the URL", "https://user:pass@chatgpt.com/client.json"],
    ["an IPv4 address", "https://93.184.216.34/client.json"],
    ["the cloud metadata address", "https://169.254.169.254/latest/meta-data"],
    ["an IPv6 address", "https://[::1]/client.json"],
    ["a single-label name", "https://localhost/client.json"],
    ["an internal name", "https://intranet/client.json"],
  ])("refuses %s", async (_label, url) => {
    const spy = mockClientServer(() => new Response("{}"));
    await expect(fetchClientMetadataResource(url)).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses anything but GET and HEAD", async () => {
    const spy = mockClientServer(() => new Response("{}"));
    await expect(fetchClientMetadataResource(CLIENT_ID, { method: "POST" })).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  it("only allows the hosts the bootcamp's AI apps use", () => {
    expect(isClientMetadataHostAllowed("https://claude.ai/oauth/metadata.json")).toBe(true);
    expect(isClientMetadataHostAllowed(CLIENT_ID)).toBe(true);
    expect(isClientMetadataHostAllowed("https://evil.example/oauth/client.json")).toBe(false);
    expect(isClientMetadataHostAllowed("https://chatgpt.com.evil.example/client.json")).toBe(false);
    expect(isClientMetadataHostAllowed("http://chatgpt.com/client.json")).toBe(false);
    expect(isClientMetadataHostAllowed("not a url")).toBe(false);
  });
});

// The same cases through the real plugin: start an authorization as the client
// whose metadata URL is CLIENT_ID and see whether the server goes ahead (to the
// sign-in page) or refuses.
async function startAuthorization(clientId: string): Promise<Response> {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "https://chatgpt.com/connector/oauth/callback",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    scope: "openid",
    state: "s",
    resource: "http://localhost/mcp",
  });
  return exports.default.fetch(
    new Request(`http://localhost/api/auth/oauth2/authorize?${params}`, { headers: { Host: "localhost" }, redirect: "manual" }),
  );
}
const validDocument = (clientId: string) =>
  new Response(
    JSON.stringify({
      client_id: clientId,
      client_name: "Test client",
      redirect_uris: ["https://chatgpt.com/connector/oauth/callback"],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
// "Went ahead" means: sent to the sign-in page, with no error.
const wentAhead = (r: Response) => (r.headers.get("Location") ?? "").includes("/sign-in");

describe("through the real CIMD plugin", () => {
  it("goes ahead for a valid document on an allowed host (the control)", async () => {
    mockClientServer(() => validDocument("https://chatgpt.com/oauth/client-ok.json"));
    expect(wentAhead(await startAuthorization("https://chatgpt.com/oauth/client-ok.json"))).toBe(true);
  });

  it.each([301, 302, 303, 307, 308])("refuses a client whose metadata URL answers %i", async (status) => {
    mockClientServer(() => new Response(null, { status, headers: { Location: "https://chatgpt.com/other.json" } }));
    expect(wentAhead(await startAuthorization(`https://chatgpt.com/oauth/client-${status}.json`))).toBe(false);
  });

  it("refuses a 304 when it has no cached document to confirm", async () => {
    mockClientServer(() => new Response(null, { status: 304 }));
    expect(wentAhead(await startAuthorization("https://chatgpt.com/oauth/client-304.json"))).toBe(false);
  });

  it("refuses a client on a host that is not allowed, without fetching it", async () => {
    const spy = mockClientServer(() => validDocument("https://evil.example/oauth/client.json"));
    expect(wentAhead(await startAuthorization("https://evil.example/oauth/client.json"))).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});
