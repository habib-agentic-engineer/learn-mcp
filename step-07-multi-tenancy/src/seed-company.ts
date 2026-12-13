// Copies the demo company's sales data into another company. Used by
// `npm run db:seed` (scripts/seed-company.ts) and by the tests, which need real
// rows in a real database. No imports of local files, so Node can run it
// directly as well as the Worker bundler.
//
// It copies the normalized tables AND the flat sheet (compare_designs needs
// both), in one transaction: all of it or none of it. It refuses a company that
// already has data. TenantContext columns get new numbers in the copy, so rows are
// matched by their natural keys (names, emails, order numbers), never by id.
import type { Client } from "pg";

export const DEMO_ORG = "org_demo";

// Parents before children, so every foreign key has its target. Deleting goes
// the other way round.
export const SEEDED_TABLES = ["categories", "products", "customers", "orders", "order_items", "staging.flat_sales"] as const;

export const ORG_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export async function seedCompany(client: Client, orgId: string): Promise<Record<string, number>> {
  if (!ORG_ID_PATTERN.test(orgId)) throw new Error("The company id may only contain letters, digits, _ and -.");
  if (orgId === DEMO_ORG) throw new Error(`${DEMO_ORG} is the source. Give another company's id.`);

  await client.query("BEGIN");
  try {
    for (const table of SEEDED_TABLES) {
      const { rows } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE org_id = $1`, [orgId]);
      if (rows[0]?.n !== "0") throw new Error(`${orgId} already has rows in ${table}. Refusing to seed over them.`);
    }

    await client.query(`INSERT INTO categories (org_id, name) SELECT $1, name FROM categories WHERE org_id = $2 ORDER BY category_id`, [orgId, DEMO_ORG]);

    await client.query(
      `INSERT INTO products (org_id, category_id, name, list_price)
       SELECT $1, nc.category_id, p.name, p.list_price
       FROM products p
       JOIN categories oc ON oc.org_id = p.org_id AND oc.category_id = p.category_id
       JOIN categories nc ON nc.org_id = $1 AND nc.name = oc.name
       WHERE p.org_id = $2 ORDER BY p.product_id`,
      [orgId, DEMO_ORG],
    );

    await client.query(`INSERT INTO customers (org_id, name, email, city) SELECT $1, name, email, city FROM customers WHERE org_id = $2 ORDER BY customer_id`, [orgId, DEMO_ORG]);

    await client.query(
      `INSERT INTO orders (org_id, order_number, customer_id, order_date)
       SELECT $1, o.order_number, nc.customer_id, o.order_date
       FROM orders o
       JOIN customers oc ON oc.org_id = o.org_id AND oc.customer_id = o.customer_id
       JOIN customers nc ON nc.org_id = $1 AND nc.email = oc.email
       WHERE o.org_id = $2 ORDER BY o.order_id`,
      [orgId, DEMO_ORG],
    );

    await client.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, no.order_id, i.line_no, np.product_id, i.quantity, i.unit_price
       FROM order_items i
       JOIN orders   oo ON oo.org_id = i.org_id AND oo.order_id   = i.order_id
       JOIN products op ON op.org_id = i.org_id AND op.product_id = i.product_id
       JOIN orders   no ON no.org_id = $1 AND no.order_number = oo.order_number
       JOIN products np ON np.org_id = $1 AND np.name = op.name
       WHERE i.org_id = $2`,
      [orgId, DEMO_ORG],
    );

    await client.query(
      `INSERT INTO staging.flat_sales
         (org_id, order_id, order_date, customer_name, customer_email, customer_city,
          product_name, product_category, product_price, quantity)
       SELECT $1, order_id, order_date, customer_name, customer_email, customer_city,
              product_name, product_category, product_price, quantity
       FROM staging.flat_sales WHERE org_id = $2 ORDER BY row_id`,
      [orgId, DEMO_ORG],
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }

  const counts: Record<string, number> = {};
  for (const table of SEEDED_TABLES) {
    const { rows } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE org_id = $1`, [orgId]);
    counts[table] = Number(rows[0]?.n);
  }
  return counts;
}

// Removes everything seedCompany copied, children before parents. For tests and
// for starting over; it never touches the demo company.
export async function removeCompanyData(client: Client, orgId: string): Promise<void> {
  if (!ORG_ID_PATTERN.test(orgId) || orgId === DEMO_ORG) throw new Error("Refusing to delete that company's data.");
  await client.query("BEGIN");
  try {
    for (const table of [...SEEDED_TABLES].reverse()) await client.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}
