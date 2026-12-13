import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Gives every test file a D1 database with the real auth schema. Applying is
// idempotent, so running it for each file is safe.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
