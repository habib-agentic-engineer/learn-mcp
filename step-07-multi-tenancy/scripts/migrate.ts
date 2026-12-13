// Applies the numbered SQL files in db/migrations/ to a Neon database, in order,
// each exactly once, and records what ran. Run from the step folder:
//
//   npm run db:migrate            (reads DEV_DATABASE_URL from .env.migrate)
//   npm run db:migrate -- --status   (shows what ran and what is waiting)
//
// This is the only code that uses the OWNER connection string, because creating
// tables needs rights the Worker should never have. The string lives in the
// git-ignored .env.migrate and is never printed. The Worker has its own,
// separate DATABASE_URL.
//
// Rules this runner enforces (book lesson 19.6):
//   - files run in name order (001_..., 002_...), so every database ends up the same
//   - a file that already ran is never run again
//   - a file that already ran must not change: edit-in-place is refused, because
//     other databases already applied the old version. Add a new numbered file.
//   - each file runs in one transaction: it fully applies or not at all
//   - a lock stops two runs from applying the same file at once

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const { Client } = pg;

const MIGRATIONS_DIR = path.join(import.meta.dirname, "..", "db", "migrations");
// Any number works, as long as nothing else in this database uses it.
const LOCK_ID = 5_050_505;

const urlVar = process.env.MIGRATE_URL_VAR ?? "DEV_DATABASE_URL";
const connectionString = process.env[urlVar];
if (!connectionString) {
  console.error(`${urlVar} is not set. Put it in .env.migrate (git-ignored) and run: npm run db:migrate`);
  process.exit(1);
}

const statusOnly = process.argv.includes("--status");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const client = new Client({ connectionString });
client.on("error", (error) => console.error("Postgres connection error:", error.message));

async function main(): Promise<void> {
  await client.connect();
  await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);

  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename   text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);

  const applied = new Map<string, string>(
    (await client.query<{ filename: string; checksum: string }>("SELECT filename, checksum FROM public.schema_migrations")).rows.map(
      (row) => [row.filename, row.checksum],
    ),
  );

  const files = (await readdir(MIGRATIONS_DIR)).filter((name) => /^\d+_.+\.sql$/.test(name)).sort();

  // Refuse before changing anything if an applied file was edited or removed.
  for (const [filename, checksum] of applied) {
    if (!files.includes(filename)) {
      throw new Error(`${filename} was applied before but is missing from db/migrations/. Restore it.`);
    }
    const current = sha256(await readFile(path.join(MIGRATIONS_DIR, filename), "utf8"));
    if (current !== checksum) {
      throw new Error(`${filename} already ran but has changed since. Never edit an applied migration: add a new numbered file instead.`);
    }
  }

  const pending = files.filter((name) => !applied.has(name));

  if (statusOnly) {
    for (const name of files) console.log(`${applied.has(name) ? "applied" : "pending"}  ${name}`);
    if (files.length === 0) console.log("No migration files yet.");
    return;
  }

  if (pending.length === 0) {
    console.log(`Up to date. ${applied.size} migration(s) applied, none pending.`);
    return;
  }

  for (const name of pending) {
    const sql = await readFile(path.join(MIGRATIONS_DIR, name), "utf8");
    console.log(`Applying ${name} ...`);
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO public.schema_migrations (filename, checksum) VALUES ($1, $2)", [name, sha256(sql)]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error(`${name} failed and was rolled back: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`Done. Applied ${pending.length} migration(s).`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
