// A test-only binding, added in vitest.config.ts (it is not in wrangler.jsonc).
declare namespace Cloudflare {
  interface Env {
    OWNER_DATABASE_URL: string;
    ENTERPRISE_OWNER_DATABASE_URL: string;
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
