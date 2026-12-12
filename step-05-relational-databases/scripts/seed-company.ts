// Copies the demo company's sales data into YOUR company, so that when you sign
// in from Claude or ChatGPT the tools have something to show you:
//
//   npm run db:seed -- <your-org-id>
//
// Your org id is the company you chose when you connected. Find it with:
//   npx wrangler d1 execute learn-mcp-step-05-auth --remote \
//     --command "select o.id, o.name, u.email from organization o join member m on m.organizationId = o.id join user u on u.id = m.userId"
//
// The copying itself lives in src/seed-company.ts, shared with the tests. It
// refuses a company that already has data, so it can never overwrite real rows.
import pg from "pg";
import { seedCompany } from "../src/seed-company.ts";

const { Client } = pg;

const orgId = process.argv[2];
if (!orgId) {
  console.error("Usage: npm run db:seed -- <your-org-id>   (letters, digits, _ and - only)");
  process.exit(1);
}

const connectionString = process.env[process.env.MIGRATE_URL_VAR ?? "DEV_DATABASE_URL"];
if (!connectionString) {
  console.error("DEV_DATABASE_URL is not set. Put it in .env.migrate (git-ignored).");
  process.exit(1);
}

const client = new Client({ connectionString });
client.on("error", (error) => console.error("Postgres connection error:", error.message));

try {
  await client.connect();
  const counts = await seedCompany(client, orgId);
  for (const [table, n] of Object.entries(counts)) console.log(`${table.padEnd(20)} ${n} rows copied to ${orgId}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
