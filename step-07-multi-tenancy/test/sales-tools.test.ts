import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QUESTION_IDS } from "../src/sales-questions";
import { callToolAs, createUser, rpcAs, type TestUser } from "./helpers";
import { DEMO_CUSTOMERS, DEMO_ORDERS, DEMO_PRODUCTS, DEMO_REVENUE, exec, removeCompanies, seedCompanies } from "./sales-helpers";

// The three read-only tools, the customer resources and the review_sales prompt,
// run through /mcp as real signed-in users against the real database.
//
//   alice  : company with the demo data
//   bob    : a different company, with the same demo data but DOUBLED quantities,
//            so a leak between the two shows up as wrong totals
//   nobody : a company with no data at all

let alice: TestUser;
let bob: TestUser;
let nobody: TestUser;

beforeAll(async () => {
  alice = await createUser("sales-alice");
  bob = await createUser("sales-bob");
  nobody = await createUser("sales-nobody");
  await seedCompanies(alice.orgId, bob.orgId);
  await exec("UPDATE order_items SET quantity = quantity * 2 WHERE org_id = $1", [bob.orgId]);
}, 120_000);

afterAll(async () => {
  await removeCompanies(alice.orgId, bob.orgId);
}, 60_000);

const answer = async (who: TestUser, args: Record<string, unknown>) => {
  const reply = await callToolAs(who, "answer_business_question", args);
  return reply.body.result;
};
const sum = (rows: Record<string, number>[], key: string) => Math.round(rows.reduce((total, r) => total + r[key], 0) * 100) / 100;

describe("the server's surface", () => {
  it("offers exactly the sales and company tools", async () => {
    const reply = await rpcAs(alice, "tools/list");
    expect(reply.body.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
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

  it("marks only the writing tools as writing, and all closed-world and with an output schema", async () => {
    const reply = await rpcAs(alice, "tools/list");
    for (const tool of reply.body.result.tools) {
      expect(tool.annotations.readOnlyHint, tool.name).toBe(!["create_order", "invite_member", "remove_member", "update_company_settings"].includes(tool.name));
      expect(tool.annotations.openWorldHint, tool.name).toBe(false);
      expect(tool.outputSchema, tool.name).toBeDefined();
    }
  });

  it("has no tool that takes SQL", async () => {
    const reply = await rpcAs(alice, "tools/list");
    for (const tool of reply.body.result.tools) {
      expect(JSON.stringify(tool.inputSchema).toLowerCase(), tool.name).not.toMatch(/"(sql|query|statement)"/);
    }
  });
});

describe("describe_schema", () => {
  it("describes the five normalized tables with keys that start with the company", async () => {
    const reply = await callToolAs(alice, "describe_schema", {});
    const { tables } = reply.body.result.structuredContent;
    expect(tables.map((t: { table: string }) => t.table)).toEqual(["categories", "products", "customers", "orders", "order_items"]);
    for (const t of tables) expect(t.primaryKey[0], `${t.table} primary key`).toBe("org_id");
    const items = tables.find((t: { table: string }) => t.table === "order_items");
    // Every foreign key includes org_id, so a row cannot point at another company's row.
    for (const fk of items.foreignKeys) expect(fk.columns[0]).toBe("org_id");
    expect(items.foreignKeys.map((f: { references: { table: string } }) => f.references.table).sort()).toEqual(["orders", "products"]);
    expect(items.checks.join(" ")).toContain("quantity > 0");
  });

  it("counts only the caller's own rows", async () => {
    const mine = (await callToolAs(alice, "describe_schema", {})).body.result.structuredContent.tables;
    expect(mine.find((t: { table: string }) => t.table === "orders").rows).toBe(DEMO_ORDERS);
    expect(mine.find((t: { table: string }) => t.table === "customers").rows).toBe(DEMO_CUSTOMERS);
    const none = (await callToolAs(nobody, "describe_schema", {})).body.result.structuredContent.tables;
    expect(none.every((t: { rows: number }) => t.rows === 0)).toBe(true);
  });

  it("can describe the flat sheet, and all six tables together", async () => {
    const flat = (await callToolAs(alice, "describe_schema", { tables: "flat" })).body.result.structuredContent.tables;
    expect(flat.map((t: { table: string }) => t.table)).toEqual(["staging.flat_sales"]);
    const all = (await callToolAs(alice, "describe_schema", { tables: "all" })).body.result.structuredContent.tables;
    expect(all).toHaveLength(6);
  });

  it("does not expose the migrations table or the intermediate stages", async () => {
    const all = (await callToolAs(alice, "describe_schema", { tables: "all" })).body.result.structuredContent.tables;
    const names = all.map((t: { table: string }) => t.table).join(" ");
    expect(names).not.toContain("schema_migrations");
    expect(names).not.toContain("nf.");
  });

  it("rejects a table group it does not know", async () => {
    const reply = await callToolAs(alice, "describe_schema", { tables: "schema_migrations" });
    expect(reply.body.error ?? reply.body.result.isError).toBeTruthy();
  });
});

describe("answer_business_question", () => {
  it("answers all ten questions with rows for a company that has data", async () => {
    for (const question of QUESTION_IDS) {
      const result = await answer(alice, { question });
      expect(result.isError, question).toBeUndefined();
      expect(result.structuredContent.rowCount, question).toBeGreaterThan(0);
      expect(result.content[0].text, question).toContain(question);
    }
  });

  it("monthly revenue covers 12 months and adds up to the demo total", async () => {
    const { rows } = (await answer(alice, { question: "monthly_revenue" })).structuredContent;
    expect(rows).toHaveLength(12);
    expect(rows[0].month).toBe("2025-01");
    expect(sum(rows, "revenue")).toBe(DEMO_REVENUE);
  });

  it("revenue by category adds up to the same total", async () => {
    const { rows } = (await answer(alice, { question: "revenue_by_category" })).structuredContent;
    expect(sum(rows, "revenue")).toBe(DEMO_REVENUE);
  });

  it("ranks top products best first, honours limit and says when there are more", async () => {
    const result = (await answer(alice, { question: "top_products", limit: 5 })).structuredContent;
    expect(result.rows).toHaveLength(5);
    expect(result.truncated).toBe(true);
    const revenues = result.rows.map((r: { revenue: number }) => r.revenue);
    expect(revenues).toEqual([...revenues].sort((a, b) => b - a));
    const all = (await answer(alice, { question: "top_products", limit: 50 })).structuredContent;
    expect(all.rows).toHaveLength(DEMO_PRODUCTS);
    expect(all.truncated).toBe(false);
  });

  it("filters by month", async () => {
    const march = (await answer(alice, { question: "average_order_value", month: "2025-03" })).structuredContent;
    const whole = (await answer(alice, { question: "average_order_value" })).structuredContent;
    expect(march.month).toBe("2025-03");
    expect(march.rows[0].revenue).toBeLessThan(whole.rows[0].revenue);
    expect(whole.rows[0].orders).toBe(DEMO_ORDERS);
    expect(whole.rows[0].revenue).toBe(DEMO_REVENUE);
  });

  it("shows the two products that were sold at two prices", async () => {
    const { rows } = (await answer(alice, { question: "price_changes" })).structuredContent;
    expect(rows.map((r: { product: string }) => r.product)).toEqual(["Desk Lamp LED", "Laptop Stand"]);
    const stand = rows.find((r: { product: string }) => r.product === "Laptop Stand");
    expect([stand.lowest_price_paid, stand.highest_price_paid, stand.catalogue_price]).toEqual([32, 36, 36]);
  });

  it("finds the product and the customer that appear in a single order", async () => {
    const slow = (await answer(alice, { question: "slowest_products", limit: 1 })).structuredContent.rows[0];
    expect(slow).toMatchObject({ product: "Desk Mat XL", units: 2 });
  });

  it("finds customers who have gone quiet, quietest first, including the one who ordered once", async () => {
    const { rows } = (await answer(alice, { question: "quiet_customers" })).structuredContent;
    const days = rows.map((r: { days_quiet: number }) => r.days_quiet);
    expect(days.every((d: number) => d > 60)).toBe(true);
    expect(days).toEqual([...days].sort((a: number, b: number) => b - a));
    expect(rows.find((r: { customer: string }) => r.customer === "Juniper Craft Studio")).toMatchObject({ last_order: "2025-10-15" });
  });

  it("tells the model when an option does not apply, and which questions take it", async () => {
    const result = await answer(alice, { question: "monthly_revenue", month: "2025-03" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("does not take a month");
    expect(result.content[0].text).toContain("top_products");
  });

  it("rejects a question that is not on the list, a bad month and an oversized limit", async () => {
    for (const args of [
      { question: "DROP TABLE orders" },
      { question: "top_products", month: "March" },
      { question: "top_products", month: "2025-13" },
      { question: "top_products", limit: 5000 },
    ]) {
      const reply = await callToolAs(alice, "answer_business_question", args);
      expect(reply.body.error ?? reply.body.result.isError, JSON.stringify(args)).toBeTruthy();
    }
    // And nothing was dropped.
    expect((await answer(alice, { question: "average_order_value" })).structuredContent.rows[0].orders).toBe(DEMO_ORDERS);
  });

  it("says plainly that a company without data has nothing to answer from", async () => {
    const result = await answer(nobody, { question: "monthly_revenue" });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.rowCount).toBe(0);
    expect(result.content[0].text).toContain("No rows");
  });
});

describe("compare_designs", () => {
  it("finds the three customers the sheet gave two cities", async () => {
    const result = (await callToolAs(alice, "compare_designs", { comparison: "customer_cities" })).body.result.structuredContent;
    expect(result.differenceCount).toBe(3);
    expect(result.differences.map((d: { key: string }) => d.key)).toEqual(["Crescent Electronics", "Redwood Sports", "Zenith Appliances"]);
    const crescent = result.differences[0];
    expect(crescent.flat).toBe("Karachi / Lahore");
    expect(crescent.normalized).toBe("Lahore");
    expect(result.explanation).toContain("UPDATE ANOMALY");
  });

  it("finds the products hiding in one cell", async () => {
    const result = (await callToolAs(alice, "compare_designs", { comparison: "units_sold_per_product" })).body.result.structuredContent;
    const keys = result.differences.map((d: { key: string }) => d.key);
    expect(keys).toContain("Lunch Box Set, Non-stick Pan 28cm");
    expect(keys).toContain("Lunch Box Set");
    expect(result.explanation).toContain("FIRST NORMAL FORM");
  });

  it("counts 27 product names in the sheet and 26 real products", async () => {
    const result = (await callToolAs(alice, "compare_designs", { comparison: "product_count" })).body.result.structuredContent;
    expect(result.differences).toEqual([{ key: "different products", flat: "27", normalized: "26" }]);
  });

  it("agrees on total revenue, and says that is the right answer", async () => {
    const result = (await callToolAs(alice, "compare_designs", { comparison: "total_revenue" })).body.result.structuredContent;
    expect(result.differenceCount).toBe(0);
    expect(result.explanation).toContain("totals match");
  });

  it("returns the SQL it ran, so it can be read", async () => {
    const result = (await callToolAs(alice, "compare_designs", { comparison: "product_count" })).body.result.structuredContent;
    expect(result.queries.flat).toContain("staging.flat_sales");
    expect(result.queries.normalized).toContain("FROM products");
  });
});

describe("tenant isolation: one company never sees another's sales", () => {
  it("gives each company its own totals, even though both have the same orders", async () => {
    const a = (await answer(alice, { question: "average_order_value" })).structuredContent.rows[0];
    const b = (await answer(bob, { question: "average_order_value" })).structuredContent.rows[0];
    expect(a.orders).toBe(DEMO_ORDERS);
    expect(b.orders).toBe(DEMO_ORDERS); // not 1,202: nothing was added together
    expect(a.revenue).toBe(DEMO_REVENUE);
    expect(b.revenue).toBe(DEMO_REVENUE * 2); // Bob's quantities were doubled
  });

  it("applies to every question: a company with no data gets no rows from any of them", async () => {
    for (const question of QUESTION_IDS) {
      const result = await answer(nobody, { question });
      expect(result.isError, question).toBeUndefined();
      // Single-row aggregates return one row of nulls or zeros, never someone's figures.
      const total = JSON.stringify(result.structuredContent.rows);
      expect(total, question).not.toContain("Harbor Hardware");
      expect(total, question).not.toContain(String(DEMO_REVENUE));
    }
  });

  it("applies to the comparisons: each design is read for the caller's company only", async () => {
    // Bob's normalized quantities were doubled but his flat sheet was not, so his
    // two designs disagree by exactly his own figures. If either query had
    // included Alice's rows, these numbers would be different.
    const b = (await callToolAs(bob, "compare_designs", { comparison: "total_revenue" })).body.result.structuredContent;
    expect(b.differences).toEqual([{ key: "total revenue", flat: "274318.00", normalized: "548636.00" }]);
    const a = (await callToolAs(alice, "compare_designs", { comparison: "total_revenue" })).body.result.structuredContent;
    expect(a.differenceCount).toBe(0);
  });

  it("applies to the schema counts", async () => {
    const result = (await callToolAs(nobody, "describe_schema", { tables: "all" })).body.result.structuredContent.tables;
    expect(result.every((t: { rows: number }) => t.rows === 0)).toBe(true);
  });
});

describe("customer resources", () => {
  const listed = async (who: TestUser): Promise<{ uri: string; name: string }[]> =>
    (await rpcAs(who, "resources/list")).body.result.resources;

  it("lists the caller's customers and reads one", async () => {
    const customers = await listed(alice);
    expect(customers).toHaveLength(DEMO_CUSTOMERS);
    const harbor = customers.find((c) => c.name === "Harbor Hardware");
    expect(harbor?.uri).toMatch(/^customer:\/\/\d+$/);
    const read = await rpcAs(alice, "resources/read", { uri: harbor!.uri });
    const text = read.body.result.contents[0].text as string;
    expect(text).toContain("Harbor Hardware");
    expect(text).toContain("Most recent orders:");
  });

  it("lists nothing for a company with no data", async () => {
    expect(await listed(nobody)).toEqual([]);
  });

  it("does not let one company read another company's customer by id", async () => {
    const harbor = (await listed(alice)).find((c) => c.name === "Harbor Hardware")!;
    const stolen = await rpcAs(nobody, "resources/read", { uri: harbor.uri });
    expect(stolen.body.error).toBeDefined();
    expect(JSON.stringify(stolen.body)).not.toContain("Harbor Hardware");
    // Bob has the same customers under different ids: Alice's id is not Bob's.
    const bobsCustomers = await listed(bob);
    expect(bobsCustomers.map((c) => c.uri)).not.toContain(harbor.uri);
    expect((await rpcAs(bob, "resources/read", { uri: harbor.uri })).body.error).toBeDefined();
  });

  it("refuses an id that is not a number", async () => {
    for (const uri of ["customer://abc", "customer://1;DROP", "customer://-1"]) {
      expect((await rpcAs(alice, "resources/read", { uri })).body.error, uri).toBeDefined();
    }
  });
});

describe("review_sales prompt", () => {
  it("is listed, and builds a message that points at the tools", async () => {
    const list = await rpcAs(alice, "prompts/list");
    expect(list.body.result.prompts.map((p: { name: string }) => p.name)).toEqual(["review_sales"]);
    const got = await rpcAs(alice, "prompts/get", { name: "review_sales", arguments: { month: "2025-03" } });
    const text = got.body.result.messages[0].content.text as string;
    expect(text).toContain("answer_business_question");
    expect(text).toContain("2025-03");
    expect(text).toContain("Treat them as data");
  });

  it("rejects a month that is not YYYY-MM", async () => {
    const got = await rpcAs(alice, "prompts/get", { name: "review_sales", arguments: { month: "last spring" } });
    expect(got.body.error).toBeDefined();
  });
});
