import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { forTenant } from "../src/tenant-db";

// These talk to a real Postgres on purpose: a mock cannot catch a wrong SQL
// statement. They run in the Workers runtime, so they also prove that `pg` can
// reach Neon from a Worker.
describe("withDb", () => {
  it("runs a parameterized query and returns the rows", async () => {
    const rows = await withDb(env.OWNER_DATABASE_URL, async (client) => {
      const result = await client.query<{ answer: number }>("SELECT $1::int AS answer", [42]);
      return result.rows;
    });
    expect(rows).toEqual([{ answer: 42 }]);
  });

  it("closes the connection and rethrows when the work fails", async () => {
    await expect(
      withDb(env.OWNER_DATABASE_URL, async (client) => {
        await client.query("SELECT * FROM table_that_does_not_exist");
      }),
    ).rejects.toThrow(/does not exist/);
  });

  it("a read-only forTenant lets Postgres itself refuse a write, and still reads", async () => {
    expect(await forTenant(env.OWNER_DATABASE_URL, { orgId: "org_demo" }, async (client) => (await client.query("SELECT 1 AS one")).rows)).toEqual([{ one: 1 }]);
    await expect(
      forTenant(env.OWNER_DATABASE_URL, { orgId: "org_demo" }, (client) => client.query("UPDATE order_items SET quantity = quantity WHERE false")),
    ).rejects.toThrow(/read-only transaction/);
  });

  it("a read-only forTenant stops a query that runs too long", async () => {
    await expect(forTenant(env.OWNER_DATABASE_URL, { orgId: "org_demo" }, (client) => client.query("SELECT pg_sleep(8)"))).rejects.toThrow(/statement timeout/);
  }, 20_000);

  it("does not leave connections open", async () => {
    // Open and close 8 times. If end() were skipped, these would pile up.
    for (let i = 0; i < 8; i++) await withDb(env.OWNER_DATABASE_URL, (client) => client.query("SELECT 1"));
    const open = await withDb(env.OWNER_DATABASE_URL, async (client) => {
      const result = await client.query<{ n: string }>(
        "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()",
      );
      return Number(result.rows[0]?.n);
    });
    expect(open).toBeLessThan(5);
  });
});
