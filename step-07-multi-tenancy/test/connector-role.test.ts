import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";

// The role the Worker signs in as. If it ever gains BYPASSRLS (for example by
// being recreated in the Neon console), every row-level security policy would be
// skipped without any error.
const asWorker = <T extends object>(sql: string) =>
  withDb(env.HYPERDRIVE.connectionString, async (client) => (await client.query<T>(sql)).rows);

describe("the connector role", () => {
  it("is what the Worker connects as, and cannot bypass row-level security", async () => {
    expect(
      await asWorker("SELECT rolname, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user"),
    ).toEqual([{ rolname: "app_connector", rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false }]);
  });

  it("is not a member of any other role, such as neon_superuser", async () => {
    expect(await asWorker("SELECT 1 FROM pg_auth_members WHERE member = current_user::regrole")).toEqual([]);
  });

  it.each([
    ["update rows", "UPDATE orders SET order_date = order_date WHERE false"],
    ["delete rows", "DELETE FROM orders WHERE false"],
    ["truncate a table", "TRUNCATE order_items"],
    ["change the catalogue", "INSERT INTO products (org_id, category_id, name, list_price) SELECT org_id, category_id, name, list_price FROM products WHERE false"],
    ["change the schema", "ALTER TABLE orders ADD COLUMN x int"],
    ["create a table", "CREATE TABLE public.x (y int)"],
  ])("cannot %s", async (_what, sql) => {
    await expect(asWorker(sql)).rejects.toThrow(/permission denied|must be owner/);
  });
});
