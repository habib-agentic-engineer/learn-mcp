import type { Client } from "pg";
import { withDb } from "./db";
import type { TenantContext } from "./tenant";

// The one way a tool reaches company data. It opens a transaction, tells
// Postgres which company this is, runs the tool's queries and commits. Row-level
// security (migration 007) then filters every query to that company.
//
// The company comes from the verified tenant, never from tool input. The
// third argument of set_config is true: the setting ends with the transaction,
// so a pooled connection never carries it to the next caller (book lesson 19.9).

export interface TenantOptions {
  /** Read-only unless the tool writes: Postgres then refuses any change. */
  write?: boolean;
}

export async function forTenant<T>(
  connectionString: string,
  tenant: Pick<TenantContext, "orgId">,
  work: (client: Client) => Promise<T>,
  { write = false }: TenantOptions = {},
): Promise<T> {
  return withDb(connectionString, async (client) => {
    await client.query(write ? "BEGIN" : "BEGIN READ ONLY");
    try {
      // A write may wait for another order of the same company to finish.
      await client.query(`SET LOCAL statement_timeout = '${write ? "20s" : "5s"}'`);
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.orgId]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}
