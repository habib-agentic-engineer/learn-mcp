[step-05 live url](https://learn-mcp-step-05.habdevsworkers.workers.dev/mcp) (not deployed yet: update this line once it is)

# Step 05 Notes: Relational databases and normal forms with Neon

The step 04 server, with business data in Neon Postgres. Sign-in data stays in D1. The sales data goes from a messy spreadsheet to a 3NF design through numbered migrations. Worker name: `learn-mcp-step-05`.

## Run it

Run everything from inside `step-05-relational-databases/`.

```bash
npm run db:ping                     # can I reach Neon? (reads DEV_DATABASE_URL in .env.migrate)
npm run db:migrate                  # apply pending db/migrations/*.sql, in order, once each
npm run db:migrate -- --status      # what ran and what is waiting
npm run db:anomalies                # the three anomalies, on the flat table (changes nothing)
npm run db:seed -- <your-org-id>    # copy the demo company's data into your own company
npm test                            # Vitest in the Workers runtime
```

- `.env.migrate` (git-ignored) holds the **owner** connection string, used only by these scripts. The Worker uses a separate `DATABASE_URL` (`.dev.vars` locally, `wrangler secret put DATABASE_URL` when deployed).
- The migration runner records a checksum of every file it applies, and refuses to continue if an applied file has been edited. To change a table, add a new numbered file.

## The flat spreadsheet (migration 001)

`staging.flat_sales`: 1,501 rows, one per order line, 601 orders, 41 customers, 2025. Every row repeats the customer's name, email and city and the product's name, category and price. Planted on purpose, and shown by `npm run db:anomalies`:

| Anomaly | What the queries showed |
| --- | --- |
| **Update** | Crescent Electronics moved Karachi to Lahore. The sheet says Karachi on 10 rows and Lahore on 5. Correcting one row leaves two cities (10 became 9 Karachi, 6 Lahore). Three customers contradict themselves this way. |
| **Insert** | A product cannot be added without a sale: `null value in column "order_id"`. The only way in is a fake order, which makes 602 orders instead of 601. |
| **Delete** | Cancelling Juniper Craft Studio's only order also deletes the customer, and the product Desk Mat XL, from the data. |
| **1NF** | 6 rows hold "Lunch Box Set, Non-stick Pan 28cm" in one cell. An exact count of Lunch Box Set is 54, a text search says 60. |

## Normalizing, one form at a time

The stages live in the `nf` schema so every one can be queried. The final tables are in `public`.

### 1NF (migration 002): one value per cell, and a key

- **Rule:** every cell holds one value, no repeating groups, every row identified by a key.
- **Breaks it:** `product_name` (6 rows hold two products, with their prices added together).
- **Fix:** one product per row. The key becomes `(org_id, order_id, product_name)`. A split row takes its price from the nearest single-product sale of that product.
- **Result:** `nf.sales_1nf`, 1,507 rows (the 6 split rows became 12).

### 2NF (migration 003): every column depends on the whole key

- **Rule:** in 1NF, and every non-key column depends on the whole key, not part of it.
- **Breaks it:** with key `(order_id, product_name)`, `order_date` and the three `customer_*` columns depend on `order_id` only, and `product_category` depends on `product_name` only.
- **Fix:** three tables, one per thing the key was mixing: `orders_2nf` (key: order), `products_2nf` (key: product), `order_items_2nf` (key: both).
- **Kept on the line:** `unit_price` and `quantity`, because they describe this product on this order.
- **Safety net:** the inserts use `GROUP BY`, so a contradiction inside one order would fail the primary key rather than be picked silently.

### 3NF (migration 004): no column depends on another non-key column

- **Rule:** in 2NF, and no non-key column depends on another non-key column.
- **Breaks it:** in `orders_2nf`, `customer_email` and `customer_city` depend on the customer (`order_id -> customer_name -> city`). In `products_2nf`, `product_category` is a fact about the category.
- **Fix:** `customers` and `categories` become their own tables. `orders` points at a customer, `products` at a category.
- **Result:** `categories` (8), `products` (26), `customers` (41), `orders` (601), `order_items` (1,507). Total revenue is 274,318.00, the same as the sheet, to the cent (a test checks it).

### The copy on purpose

`order_items.unit_price` is the price the customer paid. `products.list_price` is today's catalogue price. They look like one fact stored twice, but they are different facts: Laptop Stand rose from 32 to 36 in June, and January's sales must still say 32. Without the copy, changing the catalogue would rewrite history and last year's revenue would change.

### A decision the data forced

A `customers` table holds one city, but the sheet gave three customers two. Normalizing does not invent the truth, so I wrote a rule: the city on the customer's first order, unless a later order shows a different one, then the newest that differs.

My first rule was "the city on the most recent order". It put Redwood Sports back in Lahore, because the sheet was only half-updated after the move, so the newest row can be a stale one. A test now pins the three answers (Crescent Lahore, Redwood Karachi, Zenith Islamabad).

## The final design

Every table has `org_id`. Every primary key starts with it, and every foreign key includes it, so a row cannot point at another company's row. The database refuses, and tests prove it. Row-level security (the rule on reads) comes in step 6.

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "contains"
    products   ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        bigint category_id PK
        text name "UNIQUE per company"
    }
    products {
        text org_id PK
        bigint product_id PK
        bigint category_id FK
        text name "UNIQUE per company"
        numeric list_price "today's catalogue price"
    }
    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "UNIQUE per company"
        text city
    }
    orders {
        text org_id PK
        bigint order_id PK
        text order_number "UNIQUE per company, SO-1001"
        bigint customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        bigint order_id PK
        int line_no PK
        bigint product_id FK
        int quantity "CHECK > 0"
        numeric unit_price "the copy on purpose"
    }
```

Foreign keys all include `org_id`, for example `(org_id, customer_id) -> customers (org_id, customer_id)`. The diagram leaves it out of the lines to stay readable.

## The tools (prompt 6)

The KV notes tools, the `note://` resources and the `summarize_notes` prompt are gone, along with the `NOTES` binding. In their place, all read-only and scoped to the caller's company (`identity.orgId`, from the verified token):

| Name | What it does |
| --- | --- |
| `describe_schema` | Tables, columns, keys and rules, and how many rows your company has. Input: a group (`normalized`, `flat`, `all`), never a table name. |
| `answer_business_question` | One of ten named questions (`monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `repeat_customers`, `slowest_products`, `quiet_customers`, `price_changes`), each a fixed parameterized query. Optional `limit` and `month`. |
| `compare_designs` | Asks the same question of the flat sheet and the normalized tables (`customer_cities`, `units_sold_per_product`, `total_revenue`, `product_count`) and shows where they differ and why. Returns the SQL it ran. |
| `list_company_members` | Unchanged from step 4: admins only. |
| `customer://{id}` (resource) | One customer's profile and recent orders. |
| `review_sales` (prompt) | A short sales review that points the model at the tools. |

Why the model cannot write SQL: it picks a name from an enum, and the SQL is in `src/sales-questions.ts` and `src/design-comparisons.ts`, where a person reviewed it. Every query filters by `org_id = $1` and every join includes `org_id`, and a static test (`test/sales-questions.test.ts`) fails if one does not. Every query also runs in a `READ ONLY` transaction with a 5 second time limit, so Postgres itself refuses a write.

Things I found by testing, not by reading:

- `pg` cannot parse Postgres's `name[]` type, so `describe_schema` showed key columns as strings until I cast them to `text`.
- My first `quiet_customers` threshold (90 days) matched nobody in the demo data. 60 days finds customers, including Juniper Craft Studio, who ordered once.
- Test queries that were not scoped to one company broke as soon as other tests seeded more companies. The tests I wrote to prove isolation caught my own tests leaking.

## Data and seeding

- Migration 001 loads the demo company `org_demo`.
- `npm run db:seed -- <your-org-id>` copies the normalized tables and the flat sheet into your company, in one transaction. It refuses a company that already has data, and matches rows by name, email and order number rather than id.
- Find your org id with the `wrangler d1 execute ... --remote` command at the top of `scripts/seed-company.ts`, after you have signed in once on the deployed server.

## Decisions I made

| Decision | What I chose | Why |
| --- | --- | --- |
| Intermediate stages | Kept in a schema `nf` | Every form can be queried and compared. |
| Surrogate ids | `GENERATED ALWAYS AS IDENTITY`, with the company first in every key | Stable ids for foreign keys, and the company stays in the key. |
| Original order number | Kept as `orders.order_number` (UNIQUE per company) | People recognise "SO-1001". |
| Tests and data | Run against the migrated Neon dev branch. Each test seeds its own throwaway companies and deletes them afterwards | A mock cannot catch a wrong SQL statement. |
| `better-sqlite3` | Installed with `--ignore-scripts` | It only powers `auth.cli.ts` and has no prebuilt binary for Node 26.14. |

## Things to know

- Migrations 001 to 004 were each reset and re-applied once on my dev branch while I fixed a mistake, before anything depended on them. After that the rule applies: an applied migration is never edited.
- `pg` warns that `sslmode=require` will change meaning. It is harmless today. Using `sslmode=verify-full` in the connection strings silences it.

## Deploying

Order matters. Skipping a step gives a Worker that crashes on every request (Cloudflare error 1101):

1. `npx wrangler d1 migrations apply learn-mcp-step-05-auth --remote` (sign-in tables).
2. `npx wrangler secret put BETTER_AUTH_SECRET` (a new random value) and `npx wrangler secret put DATABASE_URL` (the `step-05` Neon branch).
3. `npm run deploy`.
4. Check `/.well-known/oauth-authorization-server` returns JSON, then connect from Claude and sign in once.
5. Find your org id, then `MIGRATE_URL_VAR=STEP05_DATABASE_URL npm run db:seed -- <org-id>`.

What went wrong for me: Claude said "Couldn't register with the sign-in service". The real cause was a missing `BETTER_AUTH_SECRET` and an empty remote D1 database, not the connector.

## Results

- [X] Works in Claude: the model explains the schema and answers a business question (screenshot: `claude.png`)
- [ ] Works in ChatGPT (screenshot: `chatgpt.png`)

## Practice questions

Practice: (write your ten answers here, for example `1 B, 2 D, …`, before you open the answers)

## Reflection

1. What I learned: 
2. What was hard and how I got past it:
3. What I will learn next on my own:
