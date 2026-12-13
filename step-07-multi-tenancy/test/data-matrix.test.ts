import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { QUESTION_IDS } from "../src/sales-questions";
import { COMPARISON_IDS } from "../src/design-comparisons";
import { createServer } from "../src/server";
import { forTenant } from "../src/tenant-db";
import { createUser, rpcAs, type TestUser } from "./helpers";
import { DEMO_CUSTOMERS, DEMO_ORDERS, DEMO_REVENUE, exec, removeCompanies, seedCompanies } from "./sales-helpers";

// The data matrix (book lesson 19.12): act as company A against every table and
// every route, and find nothing of company B's. Every text B owns carries a
// canary, so a leak anywhere is visible in the output.
//
// The routes run TWICE, because the two runs catch different bugs:
//   "as deployed"  through /mcp, connected as app_connector. Row-level security
//                  is on. Catches bad policies and queries outside forTenant.
//   "query check"  the same tools, connected as the owner, who bypasses
//                  row-level security. Only the queries' own org_id filters
//                  stand between A and B. Catches a forgotten filter, which the
//                  first run cannot see.

const CANARY = "ZZBOB";

let alice: TestUser;
let bob: TestUser;
let bobCustomer = { id: "", email: "" };

const owner = <T extends object>(sql: string, params: unknown[] = []) =>
  withDb(env.OWNER_DATABASE_URL, async (client) => (await client.query<T>(sql, params)).rows);

beforeAll(async () => {
  alice = await createUser("matrix-alice");
  bob = await createUser("matrix-bob");
  await seedCompanies(alice.orgId, bob.orgId);
  for (const sql of [
    `UPDATE categories SET name = name || ' ${CANARY}' WHERE org_id = $1`,
    `UPDATE products SET name = name || ' ${CANARY}' WHERE org_id = $1`,
    `UPDATE customers SET name = name || ' ${CANARY}', city = city || ' ${CANARY}', email = '${CANARY}.' || email WHERE org_id = $1`,
    `UPDATE orders SET order_number = order_number || '-${CANARY}' WHERE org_id = $1`,
    `UPDATE staging.flat_sales SET customer_name = customer_name || ' ${CANARY}', customer_city = customer_city || ' ${CANARY}',
       product_name = product_name || ' ${CANARY}' WHERE org_id = $1`,
    "UPDATE order_items SET quantity = quantity * 2 WHERE org_id = $1",
  ]) {
    await exec(sql, [bob.orgId]);
  }
  const [row] = await owner<{ id: string; email: string }>(
    "SELECT customer_id::text AS id, email FROM customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1",
    [bob.orgId],
  );
  bobCustomer = row!;
});

afterAll(async () => {
  await removeCompanies(alice.orgId, bob.orgId);
});

// ---------------------------------------------------------------- the tables

// Read from the catalog, so a table added later is in the matrix on its own.
const companyTables = () =>
  owner<{ name: string; enabled: boolean; forced: boolean; policies: { using: string | null; check: string | null }[] }>(
    `SELECT n.nspname || '.' || c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
            COALESCE((SELECT json_agg(json_build_object('using', p.qual, 'check', p.with_check))
                      FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname), '[]') AS policies
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
     WHERE c.relkind IN ('r', 'p') AND n.nspname NOT LIKE 'pg\\_%' ORDER BY 1`,
  );

const connector = () => env.HYPERDRIVE.connectionString;

describe("matrix: every table", () => {
  it("has forced row-level security with the company rule on reads AND writes", async () => {
    const tables = await companyTables();
    expect(tables.length).toBeGreaterThanOrEqual(10);
    const rule = "(org_id = current_setting('app.tenant_id'::text, true))";
    for (const t of tables) {
      expect({ ...t, name: t.name }).toEqual({ name: t.name, enabled: true, forced: true, policies: [{ using: rule, check: rule }] });
    }
  });

  it("shows the connector only its own company's rows, and none without a company", async () => {
    for (const { name } of await companyTables()) {
      const others = (orgId: string) =>
        forTenant(connector(), { orgId }, async (c) => (await c.query(`SELECT 1 FROM ${name} WHERE org_id <> $1 LIMIT 1`, [orgId])).rowCount);
      const bare = () => withDb(connector(), async (c) => (await c.query(`SELECT 1 FROM ${name} LIMIT 1`)).rowCount);
      // "permission denied" is also a pass: the connector cannot read it at all.
      const nothing = (n: Promise<number | null>) =>
        n.catch((e: Error) => (/permission denied/.test(e.message) ? 0 : Promise.reject(e)));
      expect(await nothing(others(alice.orgId)), name).toBe(0);
      expect(await nothing(bare()), `${name} with no company`).toBe(0);
    }
  });

  it("refuses to write a row for another company", async () => {
    const write = forTenant(
      connector(),
      alice,
      (c) =>
        c.query(
          "INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'SO-HIJACK', $2, CURRENT_DATE)",
          [bob.orgId, bobCustomer.id],
        ),
      { write: true },
    );
    await expect(write).rejects.toThrow(/row-level security/);
  });

  it("leaves no company behind on a connection after the transaction", async () => {
    await withDb(connector(), async (c) => {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [alice.orgId]);
      await c.query("COMMIT");
      expect((await c.query("SELECT 1 FROM orders LIMIT 1")).rowCount).toBe(0);
    });
  });
});

describe("matrix: ways around row-level security", () => {
  const asConnector = (sql: string) => withDb(connector(), async (c) => (await c.query(sql)).rows);
  const mine = "n.nspname NOT IN ('pg_catalog', 'information_schema') AND has_schema_privilege(n.oid, 'USAGE')";

  it("reaches no SECURITY DEFINER function", async () => {
    expect(
      await asConnector(
        `SELECT n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE p.prosecdef AND has_function_privilege(p.oid, 'EXECUTE') AND ${mine}`,
      ),
    ).toEqual([]);
  });

  it("reads no materialized view and no view that skips the caller's policies", async () => {
    expect(
      await asConnector(
        `SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('v', 'm') AND has_table_privilege(c.oid, 'SELECT') AND ${mine}
           AND (c.relkind = 'm' OR NOT COALESCE(c.reloptions @> ARRAY['security_invoker=true'], false))`,
      ),
    ).toEqual([]);
  });

  it("lets neither the connector nor the owner TRUNCATE", async () => {
    for (const { name } of await companyTables()) {
      for (const url of [connector(), env.OWNER_DATABASE_URL]) {
        const [row] = await withDb(url, async (c) => (await c.query("SELECT has_table_privilege($1, 'TRUNCATE') AS can", [name])).rows)
          // The connector may not even see the schema, which is also "cannot".
          .catch((e: Error) => (/permission denied/.test(e.message) ? [{ can: false }] : Promise.reject(e)));
        expect(row.can, name).toBe(false);
      }
    }
  });
});

// ---------------------------------------------------------------- the routes

type Rpc = (method: string, params?: unknown) => Promise<any>;

const asDeployed: Rpc = async (method, params = {}) => (await rpcAs(alice, method, params)).body;

// The same server, given the owner's connection: row-level security is bypassed.
const asOwner: Rpc = async (method, params = {}) => {
  const tenant = { userId: alice.userId, orgId: alice.orgId, role: "member" as const, tier: "shared" as const, databaseBinding: null, requestId: crypto.randomUUID() };
  const members = { list: async () => [] } as unknown as Parameters<typeof createServer>[1];
  const handler = createMcpHandler(() => createServer(env.OWNER_DATABASE_URL, members, tenant, env.SETTINGS_CACHE));
  const response = await handler(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
    createExecutionContext(),
  );
  const text = await response.text();
  return JSON.parse(text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? text);
};

describe.each([
  ["as deployed", asDeployed],
  ["query check", asOwner],
])("matrix: every route, %s", (_run, rpc) => {
  // Calls a tool and requires that nothing of Bob's is anywhere in the reply.
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const body = await rpc("tools/call", { name, arguments: args });
    expect(JSON.stringify(body), `${name} ${JSON.stringify(args)}`).not.toContain(CANARY);
    return body.result;
  };

  it("covers every tool the server offers", async () => {
    const { result } = await rpc("tools/list");
    expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "create_order",
      "describe_schema",
      "get_company_settings", // company-tools.test.ts, with the other four
      "get_sales_summary",
      "invite_member",
      "list_company_members", // reads D1, not Neon: tenancy.test.ts
      "list_my_companies",
      "list_orders",
      "remove_member",
      "update_company_settings",
    ]);
  });

  // Each route must also show Alice her own data: a query that shows nothing
  // (for example one outside forTenant) is a failure, not a pass.
  it("describe_schema counts only Alice's rows", async () => {
    const { structuredContent } = await call("describe_schema", { tables: "all" });
    const rows = Object.fromEntries(structuredContent.tables.map((t: { table: string; rows: number }) => [t.table, t.rows]));
    expect(rows.customers).toBe(DEMO_CUSTOMERS);
    expect(rows.orders).toBeGreaterThanOrEqual(DEMO_ORDERS);
    expect(rows.orders).toBeLessThan(DEMO_ORDERS + 10);
  });

  it("answer_business_question, all ten", async () => {
    for (const question of QUESTION_IDS) {
      const result = await call("answer_business_question", { question, limit: 50 });
      expect(result.structuredContent.rowCount, question).toBeGreaterThan(0);
    }
  });

  it("compare_designs, all four", async () => {
    for (const comparison of COMPARISON_IDS) {
      const result = await call("compare_designs", { comparison });
      expect(result.structuredContent.normalizedRows, comparison).toBeGreaterThan(0);
    }
  });

  it("list_orders, with and without filters", async () => {
    expect((await call("list_orders", { limit: 50 })).structuredContent.count).toBe(50);
    expect((await call("list_orders", { customer: "Harbor" })).structuredContent.count).toBeGreaterThan(0);
    // Asking for Bob by name finds nothing. (The request holds the canary, the reply must not.)
    expect((await call("list_orders", { customer: CANARY })).structuredContent.orders).toEqual([]);
    expect((await call("list_orders", { product: CANARY })).structuredContent.orders).toEqual([]);
  });

  it("get_sales_summary, every grouping", async () => {
    for (const group_by of ["month", "product", "customer"]) {
      const { structuredContent } = await call("get_sales_summary", { group_by, limit: 50 });
      expect(structuredContent.totals.revenue, group_by).toBeGreaterThanOrEqual(DEMO_REVENUE);
      expect(structuredContent.totals.revenue, group_by).toBeLessThan(DEMO_REVENUE * 1.1);
    }
  });

  it("create_order cannot use Bob's customer or product", async () => {
    const [mine] = await owner<{ email: string }>("SELECT email FROM customers WHERE org_id = $1 AND name = 'Harbor Hardware'", [alice.orgId]);
    const attempt = (customer_email: string, product: string) =>
      rpc("tools/call", {
        name: "create_order",
        arguments: { request_key: crypto.randomUUID(), customer_email, lines: [{ product, quantity: 1 }] },
      });
    expect((await attempt(bobCustomer.email, "Laptop Stand")).result.isError).toBe(true);
    expect((await attempt(mine!.email, `Laptop Stand ${CANARY}`)).result.isError).toBe(true);
    expect((await attempt(mine!.email, "Laptop Stand")).result.structuredContent.replayed).toBe(false);
  });

  it("resources list only Alice's customers, and Bob's id is exactly as missing as no id", async () => {
    const list = await rpc("resources/list");
    expect(list.result.resources).toHaveLength(DEMO_CUSTOMERS);
    expect(JSON.stringify(list)).not.toContain(CANARY);
    const read = async (id: string) => JSON.stringify((await rpc("resources/read", { uri: `customer://${id}` })).error).replaceAll(id, "ID");
    expect(await read(bobCustomer.id)).toBe(await read("999999999999"));
  });
});
