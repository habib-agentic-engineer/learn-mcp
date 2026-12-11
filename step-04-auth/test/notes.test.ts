import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { bearerFor, createUser } from "./helpers";

// /mcp now needs a signed-in user: every request below carries this one's token.
const caller = await bearerFor(await createUser("fixture"));

// Sends one JSON-RPC request to the Worker, exactly as an MCP client would.
// There is no `initialize` and no session header: each request stands alone.
async function rpc(id: number, method: string, params: unknown) {
  const response = await exports.default.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...caller,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
  );
  expect(response.status).toBe(200);
  const text = await response.text();
  const data = text.split("\n").find((line) => line.startsWith("data:"));
  return JSON.parse(data ? data.slice("data:".length).trim() : text);
}

let nextId = 1;
const call = (name: string, args: unknown) =>
  rpc(nextId++, "tools/call", { name, arguments: args });
const textOf = (reply: { result: { content: { text: string }[] } }) =>
  reply.result.content[0].text;

async function createdId(title: string, text: string): Promise<string> {
  const reply = await call("create_note", { title, text });
  return /Created note ([a-f0-9]{12})/.exec(textOf(reply))![1];
}

describe("the notes tools", () => {
  it("lists exactly the five tools", async () => {
    const reply = await rpc(nextId++, "tools/list", {});
    const names = reply.result.tools.map((tool: { name: string }) => tool.name);
    expect(names.sort()).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);
  });

  it("marks reads as read-only and delete_note as destructive", async () => {
    const reply = await rpc(nextId++, "tools/list", {});
    const byName = Object.fromEntries(
      reply.result.tools.map((tool: { name: string; annotations: Record<string, boolean>; outputSchema: unknown }) => [tool.name, tool]),
    );
    expect(byName.list_notes.annotations.readOnlyHint).toBe(true);
    expect(byName.get_note.annotations.readOnlyHint).toBe(true);
    expect(byName.create_note.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.delete_note.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const tool of Object.values(byName) as { outputSchema: unknown }[]) {
      expect(tool.outputSchema).toBeDefined();
    }
  });

  it("stores a note in KV and reads it back, then deletes it", async () => {
    const id = await createdId("Karachi Foods", "Ali wants a price list on Friday.");

    const gotReply = await call("get_note", { id });
    const got = gotReply.result.structuredContent;
    expect(textOf(gotReply)).toContain("Ali wants a price list");
    expect(got).toMatchObject({ id, title: "Karachi Foods", kind: "general" });
    expect(got.text).toContain("price list");

    const deleted = await call("delete_note", { id });
    expect(deleted.result.isError).toBeUndefined();

    const again = await call("get_note", { id });
    expect(again.result.isError).toBe(true);
  });

  it("lists summaries without the note text, in pages", async () => {
    await Promise.all(
      ["a", "b", "c"].map((t) => createdId(`Page note ${t}`, `Body ${t} must not be listed`)),
    );

    const firstReply = await call("list_notes", { limit: 2 });
    const first = firstReply.result.structuredContent;
    expect(textOf(firstReply)).toContain(first.notes[0].id);
    expect(first.notes).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    expect(JSON.stringify(first)).not.toContain("must not be listed");

    const second = (await call("list_notes", { limit: 50, cursor: first.nextCursor }))
      .result.structuredContent;
    expect(second.notes.length).toBeGreaterThan(0);
  });

  it("keeps 20 concurrent creates apart: every note is saved once", async () => {
    const ids = await Promise.all(
      Array.from({ length: 20 }, (_, i) => createdId(`Concurrent ${i}`, `Text ${i}`)),
    );
    expect(new Set(ids).size).toBe(20);
  });

  it("says what to do next when a note is not found", async () => {
    for (const tool of ["get_note", "delete_note"]) {
      const reply = await call(tool, { id: "abcdef012345" });
      expect(reply.result.isError).toBe(true);
      expect(textOf(reply)).toContain("list_notes");
    }
  });

  it("names the problem and the fix when the input is invalid", async () => {
    const badId = textOf(await call("get_note", { id: "not-an-id" }));
    expect(badId).toContain("12 lowercase hex");
    expect(badId).toContain("list_notes");

    const badKind = textOf(await call("create_note", { title: "x", text: "y", kind: "gossip" }));
    expect(badKind).toContain("follow_up");

    const tooBig = textOf(await call("list_notes", { limit: 500 }));
    expect(tooBig).toContain("<=50");
  });

  it("does not call an unknown cursor an empty store", async () => {
    const reply = await call("list_notes", { cursor: "garbage" });
    expect(textOf(reply)).toContain("without one");
  });

  it("rejects bad input before it reaches KV", async () => {
    const badId = await call("get_note", { id: "not-an-id" });
    expect(badId.result.isError).toBe(true);

    const badKind = await call("create_note", { title: "x", text: "y", kind: "gossip" });
    expect(badKind.result.isError).toBe(true);

    const empty = await call("create_note", { title: "   ", text: "y" });
    expect(empty.result.isError).toBe(true);
  });
});
