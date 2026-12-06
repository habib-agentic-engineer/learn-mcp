import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Sends one JSON-RPC request to the Worker, exactly as an MCP client would.
// Note there is no `initialize` and no session header: each request stands alone.
async function rpc(id: number, method: string, params: unknown) {
  const response = await exports.default.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        // A real HTTP client always sends Host; the handler checks it (DNS-rebinding guard).
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
  );
  expect(response.status).toBe(200);

  // The reply may be plain JSON or one server-sent event ("data: {...}").
  const text = await response.text();
  const data = text.split("\n").find((line) => line.startsWith("data:"));
  return JSON.parse(data ? data.slice("data:".length).trim() : text);
}

describe("a stateless server", () => {
  it("lists both tools without any handshake", async () => {
    const reply = await rpc(1, "tools/list", {});
    const names = reply.result.tools.map((tool: { name: string }) => tool.name);
    expect(names.sort()).toEqual(["get_time", "greet"]);
  });

  it("keeps 20 concurrent greet calls apart: each reply has its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person${i}`);

    // Promise.all starts every request before any has finished, so they overlap
    // inside the same isolate. Shared state would show up here.
    const replies = await Promise.all(
      names.map((name, i) =>
        rpc(100 + i, "tools/call", { name: "greet", arguments: { name } }),
      ),
    );

    replies.forEach((reply, i) => {
      // Each reply answers its own request id...
      expect(reply.id).toBe(100 + i);
      // ...and greets its own caller, and nobody else.
      expect(reply.result.structuredContent.greeting).toContain(`Hello, ${names[i]}!`);
      expect(reply.result.content[0].text).toContain(names[i]);
    });

    const greetings = replies.map((r) => r.result.structuredContent.greeting);
    expect(new Set(greetings).size).toBe(20);
  });

  it("returns a recoverable error for a time zone it does not know", async () => {
    const reply = await rpc(2, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Lahore" },
    });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("Asia/Karachi");
  });
});
