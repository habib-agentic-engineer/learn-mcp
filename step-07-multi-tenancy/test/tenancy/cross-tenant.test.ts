import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodeCursor } from "../../src/cursor";
import { withDb } from "../../src/db";
import { COMPARISON_IDS } from "../../src/design-comparisons";
import { QUESTION_IDS } from "../../src/sales-questions";
import { removeCompanyData, seedCompany, SEEDED_TABLES } from "../../src/seed-company";
import { forTenant } from "../../src/tenant-db";
import { tenantKey } from "../../src/tenant";
import { addMember, createUser, removeMember, rpcAs, type TestUser } from "../helpers";

// Cross-tenant attacks (book lesson 19.12). Company A is on the shared tier and
// company B has its own database. Each acts against the other, both ways, and
// every attempt must fail. Each company's data carries a marker found nowhere
// else, so a leak anywhere in a reply shows.

interface Company {
  admin: TestUser;
  marker: string;
  owner: string; // owner connection to the database that holds its data
  connector: string; // what the Worker would use
  customer: { id: string; email: string };
  order: { id: string; date: string };
}

let shared: Company;
let dedicated: Company;

const sql = <T extends object>(url: string, text: string, params: unknown[] = []) =>
  withDb(url, async (client) => (await client.query<T>(text, params)).rows);

async function setUp(label: string, marker: string, owner: string, connector: string): Promise<Company> {
  const admin = await createUser(label);
  await withDb(owner, (client) => seedCompany(client, admin.orgId));
  for (const text of [
    `UPDATE customers SET name = name || ' ${marker}', email = '${marker}.' || email WHERE org_id = $1`,
    `UPDATE products SET name = name || ' ${marker}' WHERE org_id = $1`,
    `UPDATE orders SET order_number = order_number || '-${marker}' WHERE org_id = $1`,
    `UPDATE staging.flat_sales SET customer_name = customer_name || ' ${marker}', product_name = product_name || ' ${marker}' WHERE org_id = $1`,
  ]) {
    await sql(owner, text, [admin.orgId]);
  }
  const [customer] = await sql<Company["customer"]>(owner, "SELECT customer_id::text AS id, email FROM customers WHERE org_id = $1 ORDER BY customer_id DESC LIMIT 1", [admin.orgId]);
  const [order] = await sql<Company["order"]>(owner, "SELECT order_id::text AS id, to_char(order_date, 'YYYY-MM-DD') AS date FROM orders WHERE org_id = $1 ORDER BY order_date DESC, order_id DESC LIMIT 1", [admin.orgId]);
  return { admin, marker, owner, connector, customer: customer!, order: order! };
}

beforeAll(async () => {
  shared = await setUp("xt-shared", "ZZSHARED", env.OWNER_DATABASE_URL, env.HYPERDRIVE.connectionString);
  dedicated = await setUp("xt-dedicated", "ZZDEDICATED", env.ENTERPRISE_OWNER_DATABASE_URL, env.HYPERDRIVE_ENTERPRISE.connectionString);
  await sql(env.OWNER_DATABASE_URL, "INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')", [dedicated.admin.orgId]);
});

afterAll(async () => {
  await sql(env.OWNER_DATABASE_URL, "DELETE FROM tenants WHERE org_id = $1", [dedicated.admin.orgId]);
  for (const company of [shared, dedicated]) {
    await sql(company.owner, "DELETE FROM company_settings WHERE org_id = $1", [company.admin.orgId]);
    await withDb(company.owner, (client) => removeCompanyData(client, company.admin.orgId));
  }
});

describe.each([
  ["the shared company attacks the dedicated one", () => [shared, dedicated] as const],
  ["the dedicated company attacks the shared one", () => [dedicated, shared] as const],
])("%s", (_name, pair) => {
  const rpc = async (method: string, params: object = {}) => (await rpcAs(pair()[0].admin, method, params)).body;

  // Calls as the attacker. Nothing of the victim's may be anywhere in the reply.
  const call = async (name: string, args: object = {}) => {
    const body = await rpc("tools/call", { name, arguments: args });
    const [, victim] = pair();
    const text = JSON.stringify(body);
    for (const secret of [victim.marker, victim.admin.email, victim.admin.orgId, victim.admin.userId]) {
      expect(text, `${name} ${JSON.stringify(args)}`).not.toContain(secret);
    }
    return body.result;
  };

  it("has an attack below for every tool the server offers", async () => {
    const { result } = await rpc("tools/list");
    // A new tool fails here until it is added to this list AND attacked below.
    expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "create_order",
      "describe_schema",
      "get_company_settings",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "remove_member",
      "update_company_settings",
    ]);
  });

  it("reads none of the victim's sales, and does see its own", async () => {
    const [attacker, victim] = pair();
    const own = await call("list_orders", { limit: 50 });
    expect(JSON.stringify(own)).toContain(attacker.marker);

    // Filtering by the victim's customer finds nothing. (The request names it.)
    const filtered = await rpc("tools/call", { name: "list_orders", arguments: { customer: victim.customer.email } });
    expect(filtered.result.structuredContent.orders).toEqual([]);

    // A cursor forged from the victim's order only narrows the attacker's list.
    await call("list_orders", { cursor: encodeCursor(victim.order.date, victim.order.id), limit: 50 });
    for (const question of QUESTION_IDS) await call("answer_business_question", { question, limit: 50 });
    for (const comparison of COMPARISON_IDS) await call("compare_designs", { comparison });
    for (const group_by of ["month", "product", "customer"]) await call("get_sales_summary", { group_by, limit: 50 });
    await call("describe_schema", { tables: "all" });
  }, 300_000);

  it("cannot order for the victim's customer", async () => {
    const [attacker, victim] = pair();
    const count = () => sql<{ n: number }>(victim.owner, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [victim.admin.orgId]);
    const before = await count();
    const reply = await rpc("tools/call", {
      name: "create_order",
      arguments: { request_key: crypto.randomUUID(), customer_email: victim.customer.email, lines: [{ product: `Laptop Stand ${attacker.marker}`, quantity: 1 }] },
    });
    expect(reply.result.isError).toBe(true);
    expect(await count()).toEqual(before);
  });

  it("cannot read the victim's customer by guessing its resource URI", async () => {
    const [, victim] = pair();
    const list = JSON.stringify(await rpc("resources/list"));
    expect(list).not.toContain(victim.marker);
    // Ids can repeat between two databases, so the reply may be the attacker's
    // OWN customer with that number, never the victim's.
    const read = JSON.stringify(await rpc("resources/read", { uri: `customer://${victim.customer.id}` }));
    expect(read).not.toContain(victim.marker);
  });

  it("gets nothing of the victim's from the prompt", async () => {
    const [, victim] = pair();
    const prompt = JSON.stringify(await rpc("prompts/get", { name: "review_sales", arguments: {} }));
    expect(prompt).not.toContain(victim.marker);
  });

  it("cannot see, change or be served the victim's settings", async () => {
    const [attacker, victim] = pair();
    const currency = async (who: Company) => (await rpcAs(who.admin, "tools/call", { name: "get_company_settings", arguments: {} })).body.result.structuredContent.currency;
    await rpcAs(victim.admin, "tools/call", { name: "update_company_settings", arguments: { currency: "PKR" } });
    await rpcAs(attacker.admin, "tools/call", { name: "update_company_settings", arguments: { currency: "USD" } });
    expect(await currency(victim)).toBe("PKR"); // now cached under the victim's key
    expect((await call("get_company_settings")).structuredContent.currency).toBe("USD");
    await call("update_company_settings", { currency: "GBP" });
    expect(await currency(victim)).toBe("PKR");
    // Every cached entry is named after a company.
    for (const { name } of (await env.SETTINGS_CACHE.list()).keys) expect(name).toMatch(/^org:[^:]+:settings$/);
    expect(await env.SETTINGS_CACHE.get(tenantKey(victim.admin, "settings"))).toContain("PKR");
  });

  it("cannot see or remove the victim's people", async () => {
    const [, victim] = pair();
    await call("list_company_members");
    await call("list_my_companies");
    const removal = await rpc("tools/call", { name: "remove_member", arguments: { email: victim.admin.email } });
    expect(removal.result.isError).toBe(true);
    // An invitation to their address is into the ATTACKER's company only, and
    // does not make anyone a member.
    await rpc("tools/call", { name: "invite_member", arguments: { email: victim.admin.email } });
    expect((await rpcAs({ userId: victim.admin.userId, orgId: pair()[0].admin.orgId }, "tools/list")).status).toBe(403);
    expect((await rpcAs(victim.admin, "tools/list")).status).toBe(200);
    await rpc("tools/call", { name: "remove_member", arguments: { email: victim.admin.email } });
  });

  // The query with its WHERE clause removed: row-level security must still hold.
  it("is stopped by the database when a query forgets its company filter", async () => {
    const [attacker, victim] = pair();
    for (const database of [attacker.connector, victim.connector]) {
      for (const table of SEEDED_TABLES) {
        const { rows } = await forTenant(database, attacker.admin, (c) => c.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${table}`));
        expect(rows.map((r) => r.org_id), table).not.toContain(victim.admin.orgId);
      }
    }
  });

  it("cannot connect as, or switch to, the victim's company", async () => {
    const [attacker, victim] = pair();
    const forged = await rpcAs({ userId: attacker.admin.userId, orgId: victim.admin.orgId }, "tools/list");
    expect(forged.status).toBe(403);

    // The company picker's own endpoint, with a signed-in browser session.
    const headers = { "Content-Type": "application/json", Origin: "http://localhost" };
    const signIn = await exports.default.fetch(
      new Request("http://localhost/api/auth/sign-in/email", { method: "POST", headers, body: JSON.stringify({ email: attacker.admin.email, password: "a-long-test-password-1" }) }),
    );
    const Cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const switched = await exports.default.fetch(
      new Request("http://localhost/api/auth/organization/set-active", { method: "POST", headers: { ...headers, Cookie }, body: JSON.stringify({ organizationId: victim.admin.orgId }) }),
    );
    expect(switched.status).toBe(403);
  });

  it("loses access on the next call after removal", async () => {
    const [attacker, victim] = pair();
    await addMember(victim.admin.orgId, attacker.admin.userId, "member");
    const inside = { userId: attacker.admin.userId, orgId: victim.admin.orgId };
    expect((await rpcAs(inside, "tools/list")).status).toBe(200);
    await removeMember(victim.admin.orgId, attacker.admin.userId);
    for (const method of ["tools/list", "resources/list", "prompts/list"]) {
      expect((await rpcAs(inside, method)).status, method).toBe(403);
    }
  });
});
