Live `/mcp` URL: (not deployed yet: update this line after deploying)

# Step 06 Notes: Production data tools on Neon

The step 05 server with Hyperdrive, a least-privilege role, paged and summary tools, `create_order` and row-level security. Worker name: `learn-mcp-step-06`.

## Run it

Run everything from inside `step-06-neon-production/`.

```bash
npm run db:migrate                     # dev database (DEV_DATABASE_URL in .env.migrate)
MIGRATE_URL_VAR=STEP06_DATABASE_URL npm run db:migrate   # production
npm run db:connector                   # set app_connector's password, dev
npm run db:connector -- --production   # production: then update the Hyperdrive config
npm test
```

This step uses its own Neon databases, built from the migrations, not a branch of step 05's.

## Who connects as what

- **`neondb_owner`**: migrations, seeding and test setup. It has `BYPASSRLS`, so row-level security never applies to it, even with `FORCE`.
- **`app_connector`**: the Worker. Created with SQL (migration 005) so it has no `BYPASSRLS`. It can read the sales tables and insert orders, nothing else.

## Hyperdrive

Query caching is off. The cache matches on the query and its values, not on the company set inside the transaction, so two companies sending the same query could share a cached answer (book lesson 19.9).

## Row-level security

Every tool and resource goes through `forTenant` (`src/tenant-db.ts`): begin, `set_config('app.tenant_id', $1, true)` with the company from the verified token, query, commit. Migration 007 forces a policy with `USING` and `WITH CHECK` on every table that has `org_id`.

## Which check catches which bug

I planted each bug, ran `test/data-matrix.test.ts`, and removed it.

| Planted bug | Caught by |
| --- | --- |
| `WITH CHECK (true)` on `orders` | the policy catalog check and the "refuses to write for another company" test |
| `list_orders` using `withDb` instead of `forTenant` | the route test: no company is set, so Alice sees none of her own orders |
| `list_orders` with no `org_id` filter | only the "query check" run. The deployed run still passes, because row-level security hides the other company's rows |

The "query check" run calls the same tools while connected as the owner, so only the queries' own `org_id` filters separate the two companies. The older static test does not catch this one: the query still has `org_id = $1` in its product subquery.

## create_order

- Any signed-in member of a company can create orders.
- Idempotent: each new order has a `request_key`, unique per company (migration 006). A retry returns the first order.
- No confirmation step yet beyond the tool description. That comes in step 16.

## Status

**Built and tested locally. Not deployed yet.** Last full run: 237 of 237 tests passing. No `step-06-done` tag until it is deployed and checked in Claude and ChatGPT.

| Submission checklist item | State |
| --- | --- |
| All code in `step-06-neon-production/` | Done |
| No secrets committed | Done |
| Row-level security forced, connector role has no BYPASSRLS, data matrix and query check caught each planted bug | Done |
| Deployed, and the `/mcp` URL works | To do |
| Works in Claude, screenshot `claude.png` | To do |
| Works in ChatGPT, screenshot `chatgpt.png` | To do |
| Live URL at the top of this file | To do |
| Reflection in my own words | To do (draft below) |
| Fork synced, commit pushed, tagged `step-06-done`, form updated | To do |

## Deploying later

Already in place: the D1 database and its migrations, both Neon databases (migrations 001 to 007), the connector's password and the Hyperdrive config.

1. `npx wrangler secret put BETTER_AUTH_SECRET` with a new random value.
2. `npm run deploy`.
3. Check `/.well-known/oauth-protected-resource/mcp` returns JSON, then connect from Claude and sign in.
4. Find your org id (command at the top of `scripts/seed-company.ts`), then `MIGRATE_URL_VAR=STEP06_DATABASE_URL npm run db:seed -- <org-id>`.
5. Page through orders, ask for a summary and create an order in Claude and ChatGPT. Take the screenshots.
6. Confirm in the Cloudflare dashboard, under Hyperdrive, that `learn-mcp-step-06` shows the queries.

## Practice questions

**These answers were filled in by Claude, not by me. They are not a score.**

Practice (Claude's answers): 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 B

| Q | Why, in one line | Where it shows up in this step |
| --- | --- | --- |
| 1 B | Hyperdrive pools connections for many short requests | `wrangler.jsonc` |
| 2 C | Without `FORCE`, the table owner skips the policies | migration 007 (on Neon the owner also has `BYPASSRLS`, which beats `FORCE`) |
| 3 A | A session setting stays on a pooled connection, so set it per transaction | `src/tenant-db.ts` |
| 4 D | Pages and summaries fit the model's context | `list_orders`, `get_sales_summary` |
| 5 B | One transaction saves the order and its lines together or not at all | `create_order` |
| 6 A | A local thread runs on your own computer through Remote Control | not part of the code |
| 7 D | Project scope, a credential for one branch, ask before writes | not part of the code |
| 8 C | The cache does not see the company setting, so turn it off | Hyperdrive config |
| 9 C | A matrix tries every forbidden path, and planted bugs prove it can fail | `test/data-matrix.test.ts` |
| 10 B | Different errors reveal that another company's record exists | customer resource |

My own attempt (answer the README's questions without looking above): 

## Reflection

**Draft by Claude from what happened while building. Rewrite it in your own words before submitting.**

1. What I learned: row-level security is a second guard that needs its own proof, because it also hides a forgotten `org_id` filter from ordinary tests.
2. What was hard and how I got past it: the first Neon databases were not copies of step 05's, so I built them from the migrations. Orders sent at the same moment queued on a lock and one failed, so the lock is now held for less time and writes get a longer limit.
3. What I will learn next on my own: (yours to decide)
