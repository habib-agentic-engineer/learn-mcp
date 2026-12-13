import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";

// Checks that the normalized design (migrations 002 to 004) still tells the same
// story as the flat spreadsheet it came from, and that the database itself
// refuses bad data. They read the migrated database; the ones that write do it
// inside a transaction that is always rolled back.

const one = async <T>(client: Client, sql: string, params: unknown[] = []): Promise<T> =>
  (await client.query(sql, params)).rows[0] as T;

describe("the normalized design matches the spreadsheet", () => {
  it("keeps every order and customer, and the flat table is untouched", async () => {
    await withDb(env.OWNER_DATABASE_URL, async (db) => {
      const flat = await one<{ rows: string; orders: string; customers: string }>(
        db,
        `SELECT count(*) AS rows, count(DISTINCT order_id) AS orders, count(DISTINCT customer_email) AS customers
         FROM staging.flat_sales WHERE org_id = 'org_demo'`,
      );
      const norm = await one<{ orders: string; customers: string; items: string; products: string }>(
        db,
        `SELECT (SELECT count(*) FROM orders WHERE org_id = 'org_demo') AS orders,
                (SELECT count(*) FROM customers WHERE org_id = 'org_demo') AS customers,
                (SELECT count(*) FROM order_items WHERE org_id = 'org_demo') AS items,
                (SELECT count(*) FROM products WHERE org_id = 'org_demo') AS products`,
      );
      expect(flat.rows).toBe("1501");
      expect(norm.orders).toBe(flat.orders);
      expect(norm.customers).toBe(flat.customers);
      // 6 rows held two products each, so splitting them adds 6 lines.
      expect(Number(norm.items)).toBe(Number(flat.rows) + 6);
      expect(norm.products).toBe("26");
    });
  });

  it("gives the same total revenue as the sheet, to the cent", async () => {
    await withDb(env.OWNER_DATABASE_URL, async (db) => {
      const flat = await one<{ total: string }>(db, "SELECT sum(product_price * quantity) AS total FROM staging.flat_sales WHERE org_id = 'org_demo'");
      const norm = await one<{ total: string }>(db, "SELECT sum(unit_price * quantity) AS total FROM order_items WHERE org_id = 'org_demo'");
      expect(norm.total).toBe(flat.total);
    });
  });

  it("keeps the sale price on the line when the catalogue price differs", async () => {
    await withDb(env.OWNER_DATABASE_URL, async (db) => {
      const row = await one<{ prices: string; list_price: string }>(
        db,
        `SELECT count(DISTINCT oi.unit_price) AS prices, max(p.list_price) AS list_price
         FROM order_items oi JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
         WHERE p.org_id = 'org_demo' AND p.name = 'Laptop Stand'`,
      );
      expect(row.prices).toBe("2"); // sold at 32 and at 36
      expect(row.list_price).toBe("36.00"); // today's catalogue price
    });
  });

  it("resolves the three contradictory cities to where each customer moved to", async () => {
    await withDb(env.OWNER_DATABASE_URL, async (db) => {
      const { rows } = await db.query<{ name: string; city: string }>(
        "SELECT name, city FROM customers WHERE org_id = 'org_demo' AND name = ANY($1) ORDER BY name",
        [["Crescent Electronics", "Redwood Sports", "Zenith Appliances"]],
      );
      expect(rows).toEqual([
        { name: "Crescent Electronics", city: "Lahore" },
        { name: "Redwood Sports", city: "Karachi" },
        { name: "Zenith Appliances", city: "Islamabad" },
      ]);
    });
  });

  it("keeps the sheet's city for every customer that had only one", async () => {
    await withDb(env.OWNER_DATABASE_URL, async (db) => {
      const wrong = await one<{ n: string }>(
        db,
        `SELECT count(*) AS n FROM customers c
         WHERE c.org_id = 'org_demo' AND (SELECT count(DISTINCT customer_city) FROM staging.flat_sales f WHERE f.org_id = c.org_id AND f.customer_email = c.email) = 1
           AND c.city <> (SELECT max(customer_city) FROM staging.flat_sales f WHERE f.org_id = c.org_id AND f.customer_email = c.email)`,
      );
      expect(wrong.n).toBe("0");
    });
  });
});

describe("the database refuses bad data", () => {
  // Runs `sql` in a transaction that is rolled back whatever happens.
  async function refused(sql: string, params: unknown[] = []): Promise<string> {
    return withDb(env.OWNER_DATABASE_URL, async (db) => {
      await db.query("BEGIN");
      try {
        await db.query(sql, params);
        return "accepted";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      } finally {
        await db.query("ROLLBACK");
      }
    });
  }

  it("rejects an order line that points at another company's order", async () => {
    const message = await refused(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT 'org_other', order_id, 99, product_id, 1, 1
       FROM order_items LIMIT 1`,
    );
    expect(message).toMatch(/foreign key/i);
  });

  it("rejects an order for a customer from another company", async () => {
    const message = await refused(
      `INSERT INTO orders (org_id, order_number, customer_id, order_date)
       SELECT 'org_other', 'SO-X', customer_id, current_date FROM customers LIMIT 1`,
    );
    expect(message).toMatch(/foreign key/i);
  });

  it("rejects a zero quantity, a negative price and an empty name", async () => {
    expect(await refused("UPDATE order_items SET quantity = 0 WHERE ctid = (SELECT ctid FROM order_items LIMIT 1)")).toMatch(/check constraint/i);
    expect(await refused("UPDATE order_items SET unit_price = -1 WHERE ctid = (SELECT ctid FROM order_items LIMIT 1)")).toMatch(/check constraint/i);
    expect(await refused("UPDATE customers SET name = '  ' WHERE ctid = (SELECT ctid FROM customers LIMIT 1)")).toMatch(/check constraint/i);
  });

  it("rejects a second customer with the same email in one company", async () => {
    const message = await refused(
      `INSERT INTO customers (org_id, name, email, city)
       SELECT org_id, 'Copycat', email, 'Karachi' FROM customers LIMIT 1`,
    );
    expect(message).toMatch(/unique/i);
  });

  it("allows the same email in a different company", async () => {
    expect(
      await refused(
        `INSERT INTO customers (org_id, name, email, city)
         SELECT 'org_other', name, email, city FROM customers LIMIT 1`,
      ),
    ).toBe("accepted");
  });
});
