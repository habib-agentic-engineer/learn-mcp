import { env, exports } from "cloudflare:workers";
import { afterAll, describe, expect, it } from "vitest";
import { getAuth } from "../src/worker-auth";
import { addMember, callToolAs, createUser, rpcAs } from "./helpers";
import { exec } from "./sales-helpers";

const companies: string[] = [];
const newAdmin = async (label: string) => {
  const user = await createUser(label);
  companies.push(user.orgId);
  return user;
};

afterAll(async () => {
  for (const orgId of companies) await exec("DELETE FROM company_settings WHERE org_id = $1", [orgId]);
});

const result = async (who: { userId: string; orgId: string }, name: string, args: object = {}) =>
  (await callToolAs(who, name, args)).body.result;

// A browser session for a test user (createUser uses this password).
async function signIn(email: string) {
  const response = await exports.default.fetch(
    new Request("http://localhost/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost" },
      body: JSON.stringify({ email, password: "a-long-test-password-1" }),
    }),
  );
  return response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

const accept = (cookie: string, invitationId: string) =>
  exports.default.fetch(
    new Request("http://localhost/api/auth/organization/accept-invitation", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost", Cookie: cookie },
      body: JSON.stringify({ invitationId }),
    }),
  );

const verify = async (userId: string) =>
  (await getAuth().$context).adapter.update({ model: "user", where: [{ field: "id", value: userId }], update: { emailVerified: true } });

describe("company settings", () => {
  it("are changed by admins only, kept per company and cached under the company's key", async () => {
    const admin = await newAdmin("settings-admin");
    const other = await newAdmin("settings-other");
    const staff = await createUser("settings-staff");
    await addMember(admin.orgId, staff.userId, "member");
    const member = { userId: staff.userId, orgId: admin.orgId };

    expect((await result(member, "get_company_settings")).structuredContent.currency).toBe("USD");
    expect(await env.SETTINGS_CACHE.get(`org:${admin.orgId}:settings`)).not.toBeNull();

    const refused = await result(member, "update_company_settings", { currency: "EUR" });
    expect(refused.content[0].text).toContain("Forbidden (403)");

    const saved = await result(admin, "update_company_settings", { currency: "PKR", sales_threshold: 500 });
    expect(saved.structuredContent).toEqual({ currency: "PKR", fiscal_year_start_month: 1, sales_threshold: 500 });
    // The cached copy was dropped, so the member sees the new values at once.
    expect((await result(member, "get_company_settings")).structuredContent.currency).toBe("PKR");
    expect((await result(other, "get_company_settings")).structuredContent.currency).toBe("USD");
  });
});

describe("inviting and removing members", () => {
  it("lets only admins invite and remove", async () => {
    const admin = await newAdmin("inv-admin");
    const staff = await createUser("inv-staff");
    await addMember(admin.orgId, staff.userId, "member");
    const member = { userId: staff.userId, orgId: admin.orgId };
    for (const [tool, args] of [
      ["invite_member", { email: "x@example.com" }],
      ["remove_member", { email: admin.email }],
    ] as const) {
      expect((await result(member, tool, args)).content[0].text, tool).toContain("Forbidden (403)");
    }
  });

  it("joins only the invited, verified person, and removal applies on the next call", async () => {
    const admin = await newAdmin("join-admin");
    const invitee = await createUser("join-invitee");
    const stranger = await createUser("join-stranger");
    const joined = { userId: invitee.userId, orgId: admin.orgId };

    const invitation = (await result(admin, "invite_member", { email: invitee.email })).structuredContent;
    const id = new URL(invitation.link).searchParams.get("id")!;

    await verify(stranger.userId);
    expect((await accept(await signIn(stranger.email), id)).status).toBe(403);
    const cookie = await signIn(invitee.email);
    expect((await accept(cookie, id)).status, "unverified email").toBe(403);
    expect((await rpcAs(joined, "tools/list")).status).toBe(403);

    await verify(invitee.userId);
    expect((await accept(cookie, id)).status).toBe(200);
    const mine = (await result(joined, "list_my_companies")).structuredContent.companies;
    expect(mine).toHaveLength(2);
    expect(mine.filter((c: { connected: boolean }) => c.connected)).toEqual([expect.objectContaining({ role: "member" })]);

    expect((await result(admin, "remove_member", { email: invitee.email })).structuredContent.removed).toBe(true);
    expect((await rpcAs(joined, "tools/list")).status).toBe(403);
  });

  it("cancels an open invitation, and cannot remove the caller or another company's person", async () => {
    const admin = await newAdmin("cancel-admin");
    const outsider = await newAdmin("cancel-outsider");
    const invitee = await createUser("cancel-invitee");
    const invitation = (await result(admin, "invite_member", { email: invitee.email })).structuredContent;
    expect((await result(admin, "remove_member", { email: invitee.email })).structuredContent).toMatchObject({ removed: false, invitationsCancelled: 1 });
    await verify(invitee.userId);
    const id = new URL(invitation.link).searchParams.get("id")!;
    expect((await accept(await signIn(invitee.email), id)).status).toBe(400);

    expect((await result(admin, "remove_member", { email: admin.email })).isError).toBe(true);
    expect((await result(admin, "remove_member", { email: outsider.email })).isError).toBe(true);
    expect((await rpcAs(outsider, "tools/list")).status).toBe(200);
  });
});
