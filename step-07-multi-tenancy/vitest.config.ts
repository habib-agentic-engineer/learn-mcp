import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { readFileSync } from "node:fs";

// Runs the tests inside the Workers runtime (workerd), using the same
// wrangler.jsonc that `wrangler dev` and `wrangler deploy` use.
export default defineConfig(async () => {
  // The same SQL that is applied to the real D1 database. A test-only binding
  // carries it into the Worker, and test/apply-migrations.ts applies it.
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));

  // Two logins on the dev database, both from the git-ignored .env.migrate. The
  // Worker under test connects as app_connector, like the deployed one. The
  // owner is for tests to arrange and inspect data: it bypasses row-level
  // security, so it must never be what the tools run as.
  const secrets = readFileSync(path.join(import.meta.dirname, ".env.migrate"), "utf8");
  const read = (name: string) => {
    const value = secrets.match(new RegExp(`^${name}=(.+)$`, "m"))?.[1]?.trim();
    if (!value) throw new Error(`${name} is missing from .env.migrate. See NOTES.md.`);
    return value;
  };
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = read("DEV_CONNECTOR_URL");
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = read("ENTERPRISE_DEV_CONNECTOR_URL");

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            OWNER_DATABASE_URL: read("DEV_DATABASE_URL"),
            ENTERPRISE_OWNER_DATABASE_URL: read("ENTERPRISE_DEV_DATABASE_URL"),
            // Test-only values. They replace the deployed URL in wrangler.jsonc
            // and the secret in .dev.vars, which tests must never depend on.
            BETTER_AUTH_URL: "http://localhost",
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0000",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      // The first request in each test file loads the whole Worker, including
      // Better Auth, which takes longer than the 5 s default on a cold start.
      // Seeding a company in a distant Neon region can take over 30 s.
      testTimeout: 120_000,
      hookTimeout: 120_000,
    },
  };
});
