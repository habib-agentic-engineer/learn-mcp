// The network boundary for Client ID Metadata Documents (CIMD).
//
// When Claude or ChatGPT connects, its client_id is an HTTPS URL, and our auth
// server fetches that URL to learn the client's name and redirect URIs. That is
// our server making a request to an address chosen by a stranger, so it must be
// locked down. Better Auth's own Node transport cannot run on Workers, so we
// supply this one.
//
// What the contract asks for, and what this file does about it:
// - HTTPS only, no credentials in the URL ............ checked below.
// - Never follow redirects ........................... redirect: "manual". The
//   3xx response goes back to the plugin, which rejects it. A 304 Not Modified
//   is not a redirect: the plugin sends If-None-Match to revalidate a cached
//   document, so a 304 must reach it untouched.
// - Reject IP literals and internal names ............ checked below.
// - Resolve DNS once and pin the address ............. NOT possible with fetch()
//   on Workers. Two things bound the risk instead: Workers cannot reach private
//   networks from the public internet, and isClientMetadataHostAllowed (below)
//   limits which hosts may be fetched at all.

// Only the AI apps this bootcamp connects from. Add a host here, on purpose,
// when a new client needs it.
const ALLOWED_CLIENT_HOSTS = new Set(["claude.ai", "claude.com", "chatgpt.com"]);

export function isClientMetadataHostAllowed(clientIdUrl: string): boolean {
  try {
    const url = new URL(clientIdUrl);
    return url.protocol === "https:" && ALLOWED_CLIENT_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

const TIMEOUT_MS = 5_000;

// An IPv4 literal, an IPv6 literal (URL.hostname keeps its brackets), or a
// single-label name such as "localhost" are never a real client host.
function looksInternal(hostname: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+$/.test(hostname) || hostname.startsWith("[") || !hostname.includes(".");
}

export async function fetchClientMetadataResource(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== "https:") throw new Error("Client metadata must be fetched over HTTPS.");
  if (url.username || url.password) throw new Error("Client metadata URLs must not contain credentials.");
  if (looksInternal(url.hostname)) throw new Error("Client metadata URLs must name a public host.");

  const method = init?.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") throw new Error("Only GET and HEAD are allowed.");

  return fetch(url, {
    ...init,
    method,
    redirect: "manual",
    signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS),
  });
}
