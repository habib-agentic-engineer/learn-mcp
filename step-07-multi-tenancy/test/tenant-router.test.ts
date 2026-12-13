import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { removeCompanyData, seedCompany } from "../src/seed-company";
import { databaseFor, lookupPlacement } from "../src/tenant-router";
import { callToolAs, createUser, type TestUser } from "./helpers";
import { exec, removeCompanies, seedCompanies } from "./sales-helpers";

describe("databaseFor", () => {
  const bindings = { HYPERDRIVE: { connectionString: "shared" }, HYPERDRIVE_ENTERPRISE: { connectionString: "dedicated" } };

  it("sends a shared company to the shared database, whatever else it names", () => {
    expect(databaseFor(bindings, { tier: "shared", databaseBinding: null })).toBe("shared");
    expect(databaseFor(bindings, { tier: "shared", databaseBinding: "HYPERDRIVE_ENTERPRISE" })).toBe("shared");
  });

  it("sends an enterprise company to its own database", () => {
    expect(databaseFor(bindings, { tier: "enterprise", databaseBinding: "HYPERDRIVE_ENTERPRISE" })).toBe("dedicated");
  });

  it("never falls back to the shared database for an enterprise company", () => {
    for (const databaseBinding of [null, "HYPERDRIVE", "HYPERDRIVE_MISSING"]) {
      expect(() => databaseFor(bindings, { tier: "enterprise", databaseBinding })).toThrow();
    }
  });
});

describe("a shared and an enterprise company on one server", () => {
  let small: TestUser;
  let big: TestUser;

  const dedicated = <T extends object>(sql: string, params: unknown[]) =>
    withDb(env.ENTERPRISE_OWNER_DATABASE_URL, async (c) => (await c.query<T>(sql, params)).rows);
  const shared = <T extends object>(sql: string, params: unknown[]) =>
    withDb(env.OWNER_DATABASE_URL, async (c) => (await c.query<T>(sql, params)).rows);
  const COUNT = "SELECT count(*)::int AS n FROM orders WHERE org_id = $1";

  beforeAll(async () => {
    small = await createUser("router-small");
    big = await createUser("router-big");
    await seedCompanies(small.orgId);
    await withDb(env.ENTERPRISE_OWNER_DATABASE_URL, (c) => seedCompany(c, big.orgId));
    await exec("INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')", [big.orgId]);
  });

  afterAll(async () => {
    await exec("DELETE FROM tenants WHERE org_id = $1", [big.orgId]);
    await removeCompanies(small.orgId);
    await withDb(env.ENTERPRISE_OWNER_DATABASE_URL, (c) => removeCompanyData(c, big.orgId));
  });

  it("reads each company's place from the registry, and only its own row", async () => {
    const url = env.HYPERDRIVE.connectionString;
    expect(await lookupPlacement(url, small.orgId)).toEqual({ tier: "shared", databaseBinding: null });
    expect(await lookupPlacement(url, big.orgId)).toEqual({ tier: "enterprise", databaseBinding: "HYPERDRIVE_ENTERPRISE" });
  });

  it("writes each company's order to its own database and nowhere else", async () => {
    for (const [who, mine, other] of [
      [big, dedicated, shared],
      [small, shared, dedicated],
    ] as const) {
      const [before] = await mine<{ n: number }>(COUNT, [who.orgId]);
      const [customer] = await mine<{ email: string }>("SELECT email FROM customers WHERE org_id = $1 LIMIT 1", [who.orgId]);
      const reply = await callToolAs(who, "create_order", {
        request_key: crypto.randomUUID(),
        customer_email: customer!.email,
        lines: [{ product: "Laptop Stand", quantity: 1 }],
      });
      expect(reply.body.result.isError).toBeUndefined();
      expect((await mine<{ n: number }>(COUNT, [who.orgId]))[0]!.n).toBe(before!.n + 1);
      expect((await other<{ n: number }>(COUNT, [who.orgId]))[0]!.n).toBe(0);
    }
  });
});
