import { describe, expect, it } from "vitest";
import { addMember, callToolAs, createUser, removeMember, rpcAs, setRole } from "./helpers";

// The point of step 4, still true in step 5: who you are decides what you can
// see and do. Every test here acts as a real signed-in user, through /mcp, with
// a real token. (The sales data's isolation between companies is in
// sales-tools.test.ts, because it needs seeded data.)

describe("the tools never take a company or user from the model", () => {
  it("has no company, user or tenant field in any tool's input", async () => {
    const alice = await createUser("schema");
    const reply = await rpcAs(alice, "tools/list");
    const tools = reply.body.result.tools as { name: string; inputSchema: { properties?: Record<string, unknown> } }[];
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      const fields = Object.keys(tool.inputSchema.properties ?? {}).map((f) => f.toLowerCase());
      for (const forbidden of ["orgid", "organizationid", "userid", "companyid", "tenantid", "company", "org_id", "sql", "query", "table"]) {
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
    const call = () =>
      rpcAs(admin, "tools/call", { name: "list_company_members", arguments: {} }).then((r) => r.body.result);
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

describe("a removed member's token", () => {
  it("is refused on the very next call, for tools, resources and prompts", async () => {
    const admin = await createUser("keeper");
    const leaver = await createUser("leaver");
    await addMember(admin.orgId, leaver.userId, "member");
    const connected = { userId: leaver.userId, orgId: admin.orgId };
    expect((await rpcAs(connected, "tools/list")).status).toBe(200);

    await removeMember(admin.orgId, leaver.userId);

    for (const [method, params] of [
      ["tools/list", {}],
      ["tools/call", { name: "list_orders", arguments: {} }],
      ["resources/list", {}],
      ["prompts/get", { name: "review_sales", arguments: {} }],
    ] as const) {
      const reply = await rpcAs(connected, method, params);
      expect(reply.status, method).toBe(403);
      expect(JSON.stringify(reply.body), method).toContain("no longer a member");
    }
    // They keep their own company: removal is per company.
    expect((await rpcAs(leaver, "tools/list")).status).toBe(200);
  });
});

describe("an argument that names another company", () => {
  it("changes nothing: the call still answers for the token's company", async () => {
    const mine = await createUser("arg-mine");
    const theirs = await createUser("arg-theirs");
    const reply = await callToolAs(mine, "list_company_members", {
      org_id: theirs.orgId,
      orgId: theirs.orgId,
      organizationId: theirs.orgId,
      user_id: theirs.userId,
      userId: theirs.userId,
    });
    const text = JSON.stringify(reply.body);
    expect(text).toContain(mine.email);
    expect(text).not.toContain(theirs.email);
  });
});
