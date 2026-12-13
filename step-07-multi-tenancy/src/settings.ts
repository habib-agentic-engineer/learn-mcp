import { z } from "zod";
import { forTenant } from "./tenant-db";
import { tenantKey, type TenantContext } from "./tenant";

// A company's settings: stored in its database, cached in KV under a key that
// starts with the company.

export const settingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  fiscal_year_start_month: z.number().int().min(1).max(12),
  sales_threshold: z.number().min(0).max(1_000_000_000),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 0 };

// KV can serve a deleted value for about a minute elsewhere in the world. This
// expiry also bounds how long a lost or raced deletion can matter.
const CACHE_SECONDS = 300;

const COLUMNS = "currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold";

export async function readSettings(databaseUrl: string, tenant: TenantContext, cache: KVNamespace): Promise<Settings> {
  const key = tenantKey(tenant, "settings");
  const cached = settingsSchema.safeParse(await cache.get(key, "json"));
  if (cached.success) return cached.data;

  const { rows } = await forTenant(databaseUrl, tenant, (client) =>
    client.query<Settings>(`SELECT ${COLUMNS} FROM company_settings WHERE org_id = $1`, [tenant.orgId]),
  );
  const settings = rows[0] ?? DEFAULT_SETTINGS;
  await cache.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  return settings;
}

// Changes only the fields given, then drops the cached copy.
export async function updateSettings(databaseUrl: string, tenant: TenantContext, cache: KVNamespace, changes: Partial<Settings>): Promise<Settings> {
  const { rows } = await forTenant(
    databaseUrl,
    tenant,
    (client) =>
      client.query<Settings>(
        `INSERT INTO company_settings AS s (org_id, currency, fiscal_year_start_month, sales_threshold)
         VALUES ($1, COALESCE($2, $5), COALESCE($3::int, $6), COALESCE($4::numeric, $7))
         ON CONFLICT (org_id) DO UPDATE SET
           currency = COALESCE($2, s.currency),
           fiscal_year_start_month = COALESCE($3::int, s.fiscal_year_start_month),
           sales_threshold = COALESCE($4::numeric, s.sales_threshold),
           updated_at = now()
         RETURNING ${COLUMNS}`,
        [
          tenant.orgId,
          changes.currency ?? null,
          changes.fiscal_year_start_month ?? null,
          changes.sales_threshold ?? null,
          DEFAULT_SETTINGS.currency,
          DEFAULT_SETTINGS.fiscal_year_start_month,
          DEFAULT_SETTINGS.sales_threshold,
        ],
      ),
    { write: true },
  );
  await cache.delete(tenantKey(tenant, "settings"));
  return rows[0]!;
}
