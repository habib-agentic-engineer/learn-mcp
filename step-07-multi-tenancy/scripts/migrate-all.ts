// Applies the migrations to EVERY tenant database, so no tier can fall behind.
//
//   npm run db:migrate:all                    the dev databases
//   npm run db:migrate:all -- --production    the deployed databases
//   add --status to see what is waiting without changing anything
//
// A new dedicated database is added to the list below.
import { spawnSync } from "node:child_process";
import path from "node:path";

const DATABASES = {
  dev: ["DEV_DATABASE_URL", "ENTERPRISE_DEV_DATABASE_URL"],
  production: ["STEP07_DATABASE_URL", "ENTERPRISE_DATABASE_URL"],
};

const flags = process.argv.slice(2);
const names = DATABASES[flags.includes("--production") ? "production" : "dev"];

// Checked before anything runs: a half-migrated set is what this script prevents.
const missing = names.filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(`Missing from .env.migrate: ${missing.join(", ")}. Nothing was migrated.`);
  process.exit(1);
}

const failed = names.filter((name) => {
  console.log(`\n== ${name}`);
  const run = spawnSync(process.execPath, [path.join(import.meta.dirname, "migrate.ts"), ...flags.filter((f) => f === "--status")], {
    env: { ...process.env, MIGRATE_URL_VAR: name },
    stdio: "inherit",
  });
  return run.status !== 0;
});

if (failed.length > 0) {
  console.error(`\nFAILED on: ${failed.join(", ")}. Fix it and run again: applied files are skipped.`);
  process.exit(1);
}
