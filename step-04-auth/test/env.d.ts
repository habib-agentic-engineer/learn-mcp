// A test-only binding, added in vitest.config.ts (it is not in wrangler.jsonc).
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
