// An operator's tool: puts a company on a tier, in the registry of the shared
// database. It does NOT move data.
//
//   npm run db:tier -- <org-id> enterprise HYPERDRIVE_ENTERPRISE
//   npm run db:tier -- <org-id> shared
//   add --production for the deployed registry
import pg from "pg";

const args = process.argv.slice(2).filter((a) => a !== "--production");
const [orgId, tier, binding] = args;
const urlVar = process.argv.includes("--production") ? "STEP07_DATABASE_URL" : "DEV_DATABASE_URL";

if (!orgId || !/^[A-Za-z0-9_-]+$/.test(orgId) || (tier !== "shared" && tier !== "enterprise") || (tier === "enterprise") !== Boolean(binding)) {
  console.error("Usage: npm run db:tier -- <org-id> shared | <org-id> enterprise HYPERDRIVE_<NAME> [--production]");
  process.exit(1);
}
const connectionString = process.env[urlVar];
if (!connectionString) {
  console.error(`${urlVar} is not set. Put it in .env.migrate (git-ignored).`);
  process.exit(1);
}

const client = new pg.Client({ connectionString });
await client.connect();
try {
  await client.query(
    `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, $2, $3)
     ON CONFLICT (org_id) DO UPDATE SET tier = EXCLUDED.tier, database_binding = EXCLUDED.database_binding`,
    [orgId, tier, binding ?? null],
  );
  console.log(`${orgId} is now on the ${tier} tier.`);
} finally {
  await client.end();
}
