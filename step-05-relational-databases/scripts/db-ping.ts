// Checks that the Neon connection works, without changing anything:
//   npm run db:ping
// It prints who you connected as and which database, never the connection string.
import pg from "pg";

const { Client } = pg;

const urlVar = process.env.MIGRATE_URL_VAR ?? "DEV_DATABASE_URL";
const connectionString = process.env[urlVar];
if (!connectionString) {
  console.error(`${urlVar} is not set. Put it in .env.migrate (git-ignored).`);
  process.exit(1);
}

const client = new Client({ connectionString });
client.on("error", (error) => console.error("Postgres connection error:", error.message));

try {
  await client.connect();
  const { rows } = await client.query<{ db: string; usr: string; version: string }>(
    "SELECT current_database() AS db, current_user AS usr, version() AS version",
  );
  console.log(`Connected to database "${rows[0]?.db}" as "${rows[0]?.usr}".`);
  console.log(rows[0]?.version);
} catch (error) {
  console.error("Could not connect:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
