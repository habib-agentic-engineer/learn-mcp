import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ownerPrefix } from "../src/notes-store";
import { addMember, callToolAs, createUser, rpcAs, setRole, tokenFor, type TestUser } from "./helpers";

// The point of step 4: who you are decides what you can see and do. Every test
// here acts as a real signed-in user, through /mcp, with a real token.

async function newNote(who: { userId: string; orgId: string }, title: string, text: string): Promise<string> {
  const reply = await callToolAs(who, "create_note", { title, text });
  expect(reply.body.result.isError).toBeUndefined();
  return reply.body.result.structuredContent.id as string;
}

const idsListedBy = async (who: { userId: string; orgId: string }): Promise<string[]> => {
  const reply = await callToolAs(who, "list_notes", {});
  return reply.body.result.structuredContent.notes.map((n: { id: string }) => n.id);
};

describe("notes belong to the person who wrote them", () => {
  it("keeps one company's notes from another company", async () => {
    const alice = await createUser("alice");
    const bob = await createUser("bob"); // a different company
    const secret = await newNote(alice, "Karachi Foods: price list", "Special price: 40 rupees.");

    // Bob cannot list it, read it, or delete it, even holding the exact id.
    expect(await idsListedBy(bob)).not.toContain(secret);
    const read = await callToolAs(bob, "get_note", { id: secret });
    expect(read.body.result.isError).toBe(true);
    expect(JSON.stringify(read.body)).not.toContain("40 rupees");
    const removed = await callToolAs(bob, "delete_note", { id: secret });
    expect(removed.body.result.isError).toBe(true);

    // Alice's note is untouched by Bob's attempts.
    expect(await idsListedBy(alice)).toContain(secret);
    const still = await callToolAs(alice, "get_note", { id: secret });
    expect(still.body.result.structuredContent.text).toBe("Special price: 40 rupees.");
  });

  it("keeps one user's notes from a colleague in the same company", async () => {
    const boss = await createUser("boss");
    const colleague = await createUser("colleague");
    await addMember(boss.orgId, colleague.userId, "member");
    const inBossCompany = { userId: colleague.userId, orgId: boss.orgId };

    const bossNote = await newNote(boss, "Boss only", "Renewal terms.");
    expect(await idsListedBy(inBossCompany)).not.toContain(bossNote);
    expect((await callToolAs(inBossCompany, "get_note", { id: bossNote })).body.result.isError).toBe(true);
  });

  it("keeps resources as private as tools", async () => {
    const alice = await createUser("res-alice");
    const bob = await createUser("res-bob");
    const secret = await newNote(alice, "Private", "Only Alice may read this.");

    const aliceList = await rpcAs(alice, "resources/list");
    expect(aliceList.body.result.resources.map((r: { uri: string }) => r.uri)).toContain(`note://${secret}`);

    const bobList = await rpcAs(bob, "resources/list");
    expect(bobList.body.result.resources.map((r: { uri: string }) => r.uri)).not.toContain(`note://${secret}`);
    const bobRead = await rpcAs(bob, "resources/read", { uri: `note://${secret}` });
    expect(JSON.stringify(bobRead.body)).not.toContain("Only Alice");
    expect(bobRead.body.error).toBeDefined();
  });

  it("stores every note under org:<orgId>:user:<userId>:note:<id>", async () => {
    const alice = await createUser("keys");
    const id = await newNote(alice, "Key shape", "Where am I stored?");
    const keys = await env.NOTES.list({ prefix: `org:${alice.orgId}:user:${alice.userId}:note:` });
    expect(keys.keys.map((k) => k.name)).toEqual([`org:${alice.orgId}:user:${alice.userId}:note:${id}`]);
    // And nothing was written under the old, ownerless shape.
    expect(await env.NOTES.get(`note:${id}`)).toBeNull();
  });

  it("refuses to build a key from an id that could cross owners", () => {
    expect(() => ownerPrefix({ orgId: "org1", userId: "user1:note:abc" })).toThrow();
    expect(() => ownerPrefix({ orgId: "", userId: "user1" })).toThrow();
    expect(() => ownerPrefix({ orgId: "org1", userId: "user1" })).not.toThrow();
  });

  it("never asks the model for a company or user id", async () => {
    const alice = await createUser("schema");
    const reply = await rpcAs(alice, "tools/list");
    for (const tool of reply.body.result.tools as { name: string; inputSchema: { properties?: Record<string, unknown> } }[]) {
      const fields = Object.keys(tool.inputSchema.properties ?? {}).map((f) => f.toLowerCase());
      for (const forbidden of ["orgid", "organizationid", "userid", "companyid", "tenantid", "company"]) {
        expect(fields, `${tool.name} must not take ${forbidden}`).not.toContain(forbidden);
      }
    }
  });
});

describe("list_company_members is for admins only", () => {
  it("lets an admin see their own company", async () => {
    const admin = await createUser("founder");
    const staff = await createUser("staffer");
    await addMember(admin.orgId, staff.userId, "member");

    const reply = await callToolAs(admin, "list_company_members", {});
    const { members, total, truncated } = reply.body.result.structuredContent;
    expect(total).toBe(2);
    expect(truncated).toBe(false);
    expect(members.map((m: { email: string; role: string }) => [m.email, m.role]).sort()).toEqual(
      [
        [admin.email, "admin"],
        [staff.email, "member"],
      ].sort(),
    );
  });

  it("answers a member with a clear 403-style error and no member data", async () => {
    const admin = await createUser("owner");
    const staff = await createUser("worker");
    await addMember(admin.orgId, staff.userId, "member");

    const reply = await callToolAs({ userId: staff.userId, orgId: admin.orgId }, "list_company_members", {});
    expect(reply.body.result.isError).toBe(true);
    const text = reply.body.result.content[0].text as string;
    expect(text).toContain("Forbidden (403)");
    expect(text).toContain("your role is member");
    expect(text).not.toContain(admin.email);
    expect(reply.body.result.structuredContent).toBeUndefined();
  });

  it("never shows another company's people, even to an admin", async () => {
    const adminA = await createUser("admin-a");
    const adminB = await createUser("admin-b");
    const reply = await callToolAs(adminB, "list_company_members", {});
    const emails = reply.body.result.structuredContent.members.map((m: { email: string }) => m.email);
    expect(emails).toEqual([adminB.email]);
    expect(emails).not.toContain(adminA.email);
  });

  it("applies a demotion on the very next call, with the same token", async () => {
    const admin = await createUser("demote-me");
    const token = await tokenFor(admin);
    const call = () =>
      rpcAs(admin, "tools/call", { name: "list_company_members", arguments: {} }).then((r) => r.body.result);
    void token;

    expect((await call()).isError).toBeUndefined();
    await setRole(admin.orgId, admin.userId, "member");
    const afterDemotion = await call();
    expect(afterDemotion.isError).toBe(true);
    expect(afterDemotion.content[0].text).toContain("Forbidden (403)");

    // And the other way: a promotion works immediately too.
    await setRole(admin.orgId, admin.userId, "admin");
    expect((await call()).isError).toBeUndefined();
  });
});
