import { forTenant } from "./tenant-db";
import type { TenantContext } from "./tenant";

// The one place that turns a company into a database. Tools are handed a
// connection string and never learn which tier it came from.

export type Placement = Pick<TenantContext, "tier" | "databaseBinding">;

// Reads the company's row in the registry (migration 008), which lives in the
// shared database. No row means the shared tier.
export async function lookupPlacement(sharedUrl: string, orgId: string): Promise<Placement> {
  const { rows } = await forTenant(sharedUrl, { orgId }, (client) =>
    client.query<{ tier: TenantContext["tier"]; database_binding: string | null }>(
      "SELECT tier, database_binding FROM tenants WHERE org_id = $1",
      [orgId],
    ),
  );
  const row = rows[0];
  return row ? { tier: row.tier, databaseBinding: row.database_binding } : { tier: "shared", databaseBinding: null };
}

// An enterprise company NEVER falls back to the shared database: if its binding
// is missing, the request fails. A fallback would put its data next to others'.
export function databaseFor(env: object, tenant: Placement): string {
  const binding = tenant.tier === "shared" ? "HYPERDRIVE" : tenant.databaseBinding;
  // Only a dedicated binding will do for enterprise, never the shared one.
  if (!binding || (tenant.tier === "enterprise" && !binding.startsWith("HYPERDRIVE_"))) {
    throw new Error("This company has no dedicated database configured.");
  }
  const hyperdrive = (env as Record<string, { connectionString?: unknown } | undefined>)[binding];
  if (typeof hyperdrive?.connectionString !== "string") {
    throw new Error(`The database binding ${binding} does not exist on this Worker.`);
  }
  return hyperdrive.connectionString;
}
