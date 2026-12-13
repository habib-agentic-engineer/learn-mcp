import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callToolAs, createUser, type TestUser } from "./helpers";
import { DEMO_ORDERS, DEMO_REVENUE, removeCompanies, seedCompanies } from "./sales-helpers";

let alice: TestUser;
let nobody: TestUser;

beforeAll(async () => {
  alice = await createUser("orders-alice");
  nobody = await createUser("orders-nobody");
  await seedCompanies(alice.orgId);
});

afterAll(async () => {
  await removeCompanies(alice.orgId);
});

type Order = { order_number: string; order_date: string; customer: string; total: number; items: string };

const call = async (who: TestUser, name: string, args: Record<string, unknown> = {}) =>
  (await callToolAs(who, name, args)).body.result;
const list = async (args: Record<string, unknown> = {}, who: TestUser = alice): Promise<{ orders: Order[]; nextCursor: string | null }> =>
  (await call(who, "list_orders", args)).structuredContent;

describe("list_orders", () => {
  it("returns the newest 20 by default, with a cursor", async () => {
    const page = await list();
    expect(page.orders).toHaveLength(20);
    expect(page.nextCursor).not.toBeNull();
    const dates = page.orders.map((o) => o.order_date);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("walks every order exactly once, page by page", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ limit: 50, cursor });
      seen.push(...page.orders.map((o) => o.order_number));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(DEMO_ORDERS);
    expect(new Set(seen).size).toBe(DEMO_ORDERS);
  });

  it("filters by date range, customer and product together", async () => {
    const { orders } = await list({ from: "2025-03-01", to: "2025-03-31", limit: 50 });
    expect(orders.length).toBeGreaterThan(0);
    for (const o of orders) expect(o.order_date.startsWith("2025-03")).toBe(true);

    const harbor = await list({ customer: "harbor hard", limit: 50 });
    for (const o of harbor.orders) expect(o.customer).toBe("Harbor Hardware");

    const stand = await list({ product: "laptop stand", limit: 50 });
    expect(stand.orders.length).toBeGreaterThan(0);
    for (const o of stand.orders) expect(o.items).toContain("Laptop Stand");
  });

  it("treats % as an ordinary character, not a wildcard", async () => {
    expect((await list({ customer: "%" })).orders).toEqual([]);
  });

  it.each([
    ["a made-up cursor", { cursor: "not-a-cursor" }],
    ["a backwards date range", { from: "2025-05-01", to: "2025-04-01" }],
    ["a date that does not exist", { from: "2025-02-30" }],
    ["a page that is too big", { limit: 500 }],
  ])("refuses %s", async (_what, args) => {
    const reply = await callToolAs(alice, "list_orders", args);
    expect(reply.body.error ?? reply.body.result.isError).toBeTruthy();
  });

  it("shows nothing to a company with no orders, even with another company's cursor", async () => {
    const { nextCursor } = await list();
    expect((await list({}, nobody)).orders).toEqual([]);
    expect((await list({ cursor: nextCursor! }, nobody)).orders).toEqual([]);
  });
});

describe("get_sales_summary", () => {
  const summary = async (args: Record<string, unknown>, who: TestUser = alice) => (await call(who, "get_sales_summary", args)).structuredContent;

  it("totals every month to the same figure as the whole", async () => {
    const result = await summary({ group_by: "month" });
    const added = result.rows.reduce((total: number, r: { revenue: number }) => total + r.revenue, 0);
    expect(Math.round(added * 100) / 100).toBe(DEMO_REVENUE);
    expect(result.totals.revenue).toBe(DEMO_REVENUE);
    expect(result.totals.orders).toBe(DEMO_ORDERS);
  });

  it("limits products and customers, and says there are more", async () => {
    for (const group_by of ["product", "customer"]) {
      const result = await summary({ group_by, limit: 3 });
      expect(result.rows).toHaveLength(3);
      expect(result.truncated).toBe(true);
    }
  });

  it("refuses a month when grouping by month", async () => {
    expect((await call(alice, "get_sales_summary", { group_by: "month", month: "2025-03" })).isError).toBe(true);
  });

  it("gives a company with no data nothing", async () => {
    const result = await summary({ group_by: "customer" }, nobody);
    expect(result.rows).toEqual([]);
    expect(result.totals.orders).toBe(0);
  });
});
