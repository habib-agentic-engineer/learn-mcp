import { env } from "cloudflare:workers";
import { withDb } from "../src/db";
import { removeCompanyData, seedCompany } from "../src/seed-company";

// Real sales data in a real Postgres, for the signed-in test users' companies.
// A mock cannot catch a wrong SQL statement, so the tools are tested against the
// database itself. Each test file seeds the companies it needs and removes them
// again, so runs never pile up rows on the dev branch.

export async function seedCompanies(...orgIds: string[]): Promise<void> {
  for (const orgId of orgIds) await withDb(env.OWNER_DATABASE_URL, (client) => seedCompany(client, orgId));
}

export async function removeCompanies(...orgIds: string[]): Promise<void> {
  for (const orgId of orgIds) await withDb(env.OWNER_DATABASE_URL, (client) => removeCompanyData(client, orgId));
}

// Runs one statement against the database as the owner of the dev branch, for
// arranging a test (for example, making one company's data different).
export async function exec(sql: string, params: unknown[] = []): Promise<void> {
  await withDb(env.OWNER_DATABASE_URL, async (client) => {
    await client.query(sql, params);
  });
}

// What the demo data adds up to (also asserted in normalization.test.ts).
export const DEMO_REVENUE = 274318;
export const DEMO_ORDERS = 601;
export const DEMO_CUSTOMERS = 41;
export const DEMO_PRODUCTS = 26;
