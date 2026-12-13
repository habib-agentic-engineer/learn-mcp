import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { callToolAs, createUser, type TestUser } from "./helpers";
import { DEMO_ORDERS, exec, removeCompanies, seedCompanies } from "./sales-helpers";

let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
  alice = await createUser("write-alice");
  bob = await createUser("write-bob");
  await seedCompanies(alice.orgId, bob.orgId);
});

afterAll(async () => {
  await removeCompanies(alice.orgId, bob.orgId);
});

const count = (table: "orders" | "order_items", orgId: string) =>
  withDb(env.OWNER_DATABASE_URL, async (client) =>
    Number((await client.query(`SELECT count(*) AS n FROM ${table} WHERE org_id = $1`, [orgId])).rows[0].n),
  );

let email = "";
const emailOf = async (orgId: string) =>
  withDb(env.OWNER_DATABASE_URL, async (client) =>
    (await client.query("SELECT email FROM customers WHERE org_id = $1 AND name = 'Harbor Hardware'", [orgId])).rows[0].email as string,
  );

const create = async (who: TestUser, args: Record<string, unknown>) => {
  email ||= await emailOf(alice.orgId);
  const reply = await callToolAs(who, "create_order", {
    request_key: crypto.randomUUID(),
    customer_email: email,
    lines: [{ product: "Laptop Stand", quantity: 2 }],
    ...args,
  });
  return reply.body.result ?? { isError: true, content: [{ text: JSON.stringify(reply.body.error) }] };
};

describe("create_order", () => {
  it("saves the order and its lines at the catalogue price, with the next number", async () => {
    const lines = await count("order_items", alice.orgId);
    const { structuredContent } = await create(alice, {
      lines: [{ product: "laptop stand", quantity: 2 }, { product: "Desk Mat XL", quantity: 1 }],
    });
    const { order, replayed } = structuredContent;
    expect(replayed).toBe(false);
    expect(order.order_number).toMatch(/^SO-\d+$/);
    expect(order.lines.map((l: { product: string }) => l.product)).toEqual(["Laptop Stand", "Desk Mat XL"]);
    expect(order.lines[0].unit_price).toBe(36);
    expect(await count("order_items", alice.orgId)).toBe(lines + 2);
  });

  it("keeps the price paid when the catalogue price changes later", async () => {
    const key = crypto.randomUUID();
    await create(alice, { request_key: key });
    await exec("UPDATE products SET list_price = 99 WHERE org_id = $1 AND name = 'Laptop Stand'", [alice.orgId]);
    const replay = (await create(alice, { request_key: key })).structuredContent;
    expect(replay.order.lines[0].unit_price).toBe(36);
    await exec("UPDATE products SET list_price = 36 WHERE org_id = $1 AND name = 'Laptop Stand'", [alice.orgId]);
  });

  it("creates one order however often the same call is repeated, even at the same moment", async () => {
    const before = await count("orders", alice.orgId);
    const key = crypto.randomUUID();
    const results = await Promise.all([1, 2, 3].map(() => create(alice, { request_key: key })));
    expect(await count("orders", alice.orgId)).toBe(before + 1);
    expect(new Set(results.map((r) => r.structuredContent.order.order_number)).size).toBe(1);
    expect(results.filter((r) => !r.structuredContent.replayed)).toHaveLength(1);
  });

  it("refuses a key reused for a different order", async () => {
    const key = crypto.randomUUID();
    await create(alice, { request_key: key });
    const reply = await create(alice, { request_key: key, lines: [{ product: "Laptop Stand", quantity: 5 }] });
    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain("different order");
  });

  it("gives different numbers to different orders made at the same moment", async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => create(alice, {})));
    expect(results.filter((r) => r.isError).map((r) => r.content[0].text)).toEqual([]);
    expect(new Set(results.map((r) => r.structuredContent.order.order_number)).size).toBe(4);
  });

  it.each([
    ["an unknown product", { lines: [{ product: "Flux Capacitor", quantity: 1 }] }],
    ["one good and one unknown product", { lines: [{ product: "Laptop Stand", quantity: 1 }, { product: "Nope", quantity: 1 }] }],
    ["the same product twice", { lines: [{ product: "Laptop Stand", quantity: 1 }, { product: "laptop stand", quantity: 1 }] }],
    ["an unknown customer", { customer_email: "nobody@example.com" }],
    ["a quantity of zero", { lines: [{ product: "Laptop Stand", quantity: 0 }] }],
    ["no lines", { lines: [] }],
    ["a short key", { request_key: "abc" }],
  ])("refuses %s and saves nothing", async (_what, args) => {
    const before = [await count("orders", alice.orgId), await count("order_items", alice.orgId)];
    expect((await create(alice, args)).isError).toBe(true);
    expect([await count("orders", alice.orgId), await count("order_items", alice.orgId)]).toEqual(before);
  });

  it("writes only into the caller's company, and keys are per company", async () => {
    const key = crypto.randomUUID();
    await create(alice, { request_key: key });
    const before = await count("orders", alice.orgId);
    const theirs = await create(bob, { request_key: key, customer_email: await emailOf(bob.orgId) });
    expect(theirs.structuredContent.replayed).toBe(false);
    expect(await count("orders", bob.orgId)).toBe(DEMO_ORDERS + 1);
    expect(await count("orders", alice.orgId)).toBe(before);
  });
});
