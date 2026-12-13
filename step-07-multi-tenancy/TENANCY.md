# Tenancy decision record

Step 07, Stockroom sales server. Status: **proposed**. No code has changed yet.

## Context

Stockroom serves many small distributors on a shared plan, and one large retailer that requires its own database and its own sign-in. One deployment serves them all. A company (tenant) is a Better Auth organization, and every business row already carries its `org_id`.

## The three ways to keep data apart

| | Shared tables with row-level security (pool) | Schema per company (bridge) | Database or Neon project per company (silo) |
| --- | --- | --- | --- |
| **Isolation** | Logical. A policy filters every query to the company set for the transaction. Wrong code that sets the wrong company defeats it. | Logical. Depends on each request using the right schema and grants. | Physical for a separate project. Depends on the router picking the right connection. |
| **Cost** | Lowest: a company is a few rows. | Low, but every company adds a full set of tables. | Highest: its own compute when active, plus one Hyperdrive config each. |
| **Migrations** | Run once. | Run once per company. | Run once per database, so it needs a script and drift is possible. |
| **Noisy neighbours** | Shared compute and connections: one company's heavy queries slow the others. | Same as shared tables, and very many schemas strain the catalog. | A separate project has its own compute. A second database in the *same* project does not. |
| **Backups and restore** | Restoring one company means restoring a copy and moving only its rows back. | Similar, but a schema is easier to copy out than rows. | A project can be restored to a point in time without touching anyone else. |
| **Compliance** | Hard to meet "our data must be separate" or "in this country". | Same database and region, so it rarely helps. | Own region, own credentials, easy to export or delete. |

## Decision

1. **Shared tables with row-level security by default.** One migration run, lowest cost, and the guard is already built and tested (migration 007, `forTenant`).
2. **A dedicated Neon database, in its own Neon project, for the enterprise tier.** A separate project gives the retailer its own compute, restore history and region, which a second database inside the shared project would not.
3. **Not schema per company.** It pays the repeated-migration cost without giving real separation.

Neon's [multitenancy guide](https://neon.com/docs/guides/multitenancy) recommends a project per tenant where possible. We differ for the small distributors: there are many of them, each is small, and one schema to migrate matters more to us than separate compute. The book's advice ([19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/)) is the same as ours: start in shared tables, and move a company out only for a reason you can write down.

**Reasons to move a company to the enterprise tier:** a contract requires separate or in-country data, it needs its own restore point, or its load slows other companies even with limits.

**What this costs us:** two paths to keep working, migrations that must reach every database, and a tenant router that becomes security-critical. The dedicated database keeps `org_id` and row-level security too, so both tiers run the same SQL and a routing mistake still meets the policy.

## Rules

- The company comes only from the verified token. No tool, resource or prompt takes a company or user ID. Changing company means reconnecting.
- Membership and role are read from D1 on every request, so removal or demotion applies on the next call.
- Tools never know which tier they are on.
- Every name the server stores or sends starts with the company (`org:<orgId>:...`).

## Every place the server touches company data

| Place | How it gets the company today | Plan |
| --- | --- | --- |
| Token and request (`index.ts`, `identity.ts`) | Company from the token claim; membership and role read from D1 on every request | Becomes the tenant module: adds `tier` and a `requestId`, and hands one `TenantContext` to every handler |
| Company choice at sign-in (`auth.ts`, `/select-company`) | Membership re-checked before the company goes into the token | Keep. Test with a user in two companies on the deployed server |
| `list_orders` | `forTenant` plus `org_id = $1` | Takes the context; the router picks the database |
| `get_sales_summary` | Same | Same |
| `answer_business_question` | Same | Same |
| `compare_designs` | Same (reads `staging.flat_sales` too) | Same |
| `describe_schema` | Same for row counts; table structure is not company data | Same |
| `create_order` | Same, in a write transaction with a per-company lock | Same. Idempotency keys stay unique per company |
| `list_company_members` | `identity.orgId` against D1; admin checked in the tool | Takes the context. Sign-in data stays in D1 for both tiers |
| `customer://{id}` resource and its list | `forTenant`; another company's ID looks exactly like a missing one | Takes the context. Results that depend on the caller are marked `cacheScope: "private"` |
| `review_sales` prompt | Reads no data | Receives the context like every handler, and still reads nothing |
| Page cursor (`cursor.ts`) | Holds only a date and order ID, no company | Keep. It only narrows a query already limited to the caller. [19.10](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/) suggests binding handles to company and person; we accept the gap for this read-only cursor |
| Workers KV | Not used yet | Company settings cached under `tenantKey(ctx, "settings")`, cleared on update |
| Logs (`errors.ts`, `db.ts`) | Tool name and error code only, no company | Add `requestId`, `orgId` and `userId`. Never tokens, SQL, rows or connection strings |
| Scripts (`migrate.ts`, `seed-company.ts`) | Run as the owner, outside the Worker | `migrate` runs across every tenant database; `seed` must be told which one |

## Where the tier is stored

A `tenants` table (`org_id`, `tier`, `database_binding`) in the **shared** Neon database, with forced row-level security like every other table. The connector may only read it: it sets the company from the token, then reads that one row. D1 stays for sign-in data only. A company with no row is on the shared tier. A row naming a binding the Worker does not have is an error, never a fall back to the shared database.

The tool cannot change its own tier; only an operator can, with the owner's connection.

## Known gaps after this step

- **No per-company rate limit yet.** Today there are only query timeouts (5 s reads, 20 s writes), and shared-tier companies share one connection pool. Per-company limits arrive with Durable Objects in step 11.
- **Row-level security trusts the setting.** It cannot catch code that sets the wrong company, so the company is set in one place and the cross-tenant suite tests it.

## Cross-tenant test results

`test/tenancy/cross-tenant.test.ts` sets up company A on the shared tier and company B on its own database, marks each one's data, and runs every attack in both directions. It runs with `npm test`.

| Attack | Result |
| --- | --- |
| Every read tool, filters naming the other company, a forged page cursor | Refused: nothing of the other company's in any reply |
| `create_order` for the other company's customer | Refused, no row written |
| Guessed `customer://` URI, resource list, prompt | Nothing of the other company's |
| Reading or changing settings, KV key names | Each company sees only its own; every key starts `org:<orgId>:` |
| Listing or removing the other company's people | Refused |
| Query with its `WHERE` clause removed, on both databases | Row-level security returns no rows of the other company |
| Token naming a company the user is not in, `set-active` to it | 403 |
| Access after removal | 403 on the next call |

This server has no notes, so the resource URI attacks use customer resources.

**Can the suite fail?** Each bug below was planted alone, the suite run, and the bug removed (20 of 20 pass without them):

| Planted bug | Failing tests |
| --- | --- |
| Router always uses the shared database | 1 (the enterprise company no longer sees its own data) |
| Settings cache key without the company | 2 |
| Membership not checked on each request | 6 |

A missing `org_id` filter in a tool is not visible here, because row-level security hides the rows. The "query check" run in `test/data-matrix.test.ts` covers that.

The tests connect straight to the dev databases, not through Hyperdrive. The deployed check in Claude and ChatGPT is still to do.

## Members and invitations

- Admins invite with `invite_member` and remove with `remove_member`. Both name a person by email, never by ID. A removed member is refused on their next call.
- The invitee opens the link on the server's own page, signs in and accepts. Better Auth accepts only if the signed-in email equals the invited one **and is verified**. Invitations last 48 hours.
- **Limit: the server sends no email.** The admin passes the link on, and nothing verifies addresses automatically. Until email or single sign-on provides that, an operator checks the person's identity and marks the address verified:

```bash
npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "update user set emailVerified = 1 where email = 'person@example.com'"
```

## Company settings

Stored in each company's own database with row-level security, cached in Workers KV under `org:<orgId>:settings` for up to 5 minutes and cleared on update. KV is eventually consistent, so another region may serve the old value for about a minute. The settings are for reading and display; no permission or limit is enforced from the cache.
