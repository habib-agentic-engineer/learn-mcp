// Gives app_connector (migration 005) a new random password and saves the
// connection string in git-ignored files. It is never printed.
//
//   npm run db:connector                   the dev database (also sets up local runs)
//   npm run db:connector -- --production   the step-07 database, for Hyperdrive
//   add --enterprise for the dedicated enterprise databases
//
// The strings use Neon's DIRECT host (no "-pooler"): Hyperdrive does the pooling.
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const root = path.join(import.meta.dirname, "..");
const production = process.argv.includes("--production");
const enterprise = process.argv.includes("--enterprise");
const ownerVar = enterprise
  ? production ? "ENTERPRISE_DATABASE_URL" : "ENTERPRISE_DEV_DATABASE_URL"
  : production ? "STEP07_DATABASE_URL" : "DEV_DATABASE_URL";

const ownerUrl = process.env[ownerVar];
if (!ownerUrl) {
  console.error(`${ownerVar} is not set. Put it in .env.migrate (git-ignored).`);
  process.exit(1);
}

// Replaces NAME=... in a dotenv file, or adds it.
async function setVar(file: string, name: string, value: string): Promise<void> {
  const full = path.join(root, file);
  const text = await readFile(full, "utf8").catch(() => "");
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, "m");
  await writeFile(full, pattern.test(text) ? text.replace(pattern, () => line) : `${text.replace(/\n*$/, "\n")}${line}\n`);
}

const password = randomBytes(32).toString("base64url");
const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();
try {
  // ALTER ROLE takes no parameters, so the value is escaped by the driver.
  await client.query(`ALTER ROLE app_connector LOGIN PASSWORD ${client.escapeLiteral(password)}`);
} finally {
  await client.end();
}

const url = new URL(ownerUrl);
url.username = "app_connector";
url.password = password;
url.hostname = url.hostname.replace("-pooler.", ".");

await setVar(".env.migrate", ownerVar.replace("DATABASE_URL", "CONNECTOR_URL"), url.href);
if (!production) {
  // wrangler dev reads this instead of going through Hyperdrive.
  const binding = enterprise ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";
  await setVar(".env", `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`, url.href);
}
console.log(`app_connector can now sign in to the ${production ? "production" : "dev"} ${enterprise ? "enterprise" : "shared"} database. The string was saved, not printed.`);
