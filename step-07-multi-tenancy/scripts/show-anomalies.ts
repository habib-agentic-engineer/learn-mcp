// Shows the three anomalies (update, insert, delete) and the 1NF problem in the
// flat spreadsheet table, with real queries:
//
//   npm run db:anomalies
//
// Safe to run any time: every demo that changes data runs in a transaction that
// is ALWAYS rolled back, so staging.flat_sales is never altered. It reads the
// dev branch through .env.migrate and never prints the connection string.
import pg from "pg";

const { Client } = pg;

const connectionString = process.env[process.env.MIGRATE_URL_VAR ?? "DEV_DATABASE_URL"];
if (!connectionString) {
  console.error("DEV_DATABASE_URL is not set. Put it in .env.migrate (git-ignored).");
  process.exit(1);
}

const client = new Client({ connectionString });
client.on("error", (error) => console.error("Postgres connection error:", error.message));

// Prints the SQL first, then what it returned, so you can read it before
// trusting it and compare it with what you predicted.
async function show(sql: string, params: unknown[] = []): Promise<pg.QueryResult> {
  console.log(`\n  SQL> ${sql.trim().replace(/\s+/g, " ")}`);
  const result = await client.query(sql, params);
  if (result.rows.length > 0) console.table(result.rows);
  else if (result.command !== "SELECT") console.log(`  (${result.command}: ${result.rowCount} row(s))`);
  else console.log("  (no rows)");
  return result;
}

const title = (text: string) => console.log(`\n${"=".repeat(72)}\n${text}\n${"=".repeat(72)}`);

try {
  await client.connect();

  title("0. The sheet");
  await show(`SELECT count(*) AS rows, count(DISTINCT order_id) AS orders,
                     count(DISTINCT customer_name) AS customers,
                     count(DISTINCT product_name) AS product_names
              FROM staging.flat_sales`);

  title("1. UPDATE anomaly: one fact (a customer's city) is stored on many rows");
  console.log("Crescent Electronics moved from Karachi to Lahore. Where does the sheet say they live?");
  await show(`SELECT customer_city, count(*) AS rows FROM staging.flat_sales
              WHERE customer_name = 'Crescent Electronics' GROUP BY customer_city ORDER BY rows DESC`);
  console.log("\nSomeone spots one row that still says Karachi and corrects it (how these sheets usually get edited):");
  await client.query("BEGIN");
  await show(`UPDATE staging.flat_sales SET customer_city = 'Lahore'
              WHERE row_id = (SELECT row_id FROM staging.flat_sales
                              WHERE customer_name = 'Crescent Electronics' AND customer_city = 'Karachi'
                              ORDER BY row_id DESC LIMIT 1)`);
  await show(`SELECT customer_city, count(*) AS rows FROM staging.flat_sales
              WHERE customer_name = 'Crescent Electronics' GROUP BY customer_city ORDER BY rows DESC`);
  console.log("\nStill two cities. To fix the fact for real, this many rows must change:");
  await show(`SELECT count(*) AS rows_to_change FROM staging.flat_sales
              WHERE customer_name = 'Crescent Electronics' AND customer_city <> 'Lahore'`);
  await client.query("ROLLBACK");
  console.log("\nAll customers whose city already disagrees with itself:");
  await show(`SELECT customer_name, array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
              FROM staging.flat_sales GROUP BY customer_name
              HAVING count(DISTINCT customer_city) > 1 ORDER BY customer_name`);

  title("2. INSERT anomaly: a product cannot exist without a sale");
  console.log("Stockroom adds a new product to the catalogue before anyone has bought it:");
  await client.query("BEGIN");
  await client.query("SAVEPOINT try_insert");
  try {
    await show(`INSERT INTO staging.flat_sales (org_id, product_name, product_category, product_price, quantity)
                VALUES ('org_demo', 'Ergonomic Footrest', 'Furniture', 39.00, 0)`);
  } catch (error) {
    console.log(`  Refused: ${error instanceof Error ? error.message : error}`);
    await client.query("ROLLBACK TO SAVEPOINT try_insert");
  }
  console.log("\nThe only way in is a fake order, which pollutes every report (an order that never happened):");
  await show(`INSERT INTO staging.flat_sales
                (org_id, order_id, order_date, customer_name, customer_email, customer_city,
                 product_name, product_category, product_price, quantity)
              VALUES ('org_demo', 'SO-FAKE', current_date, 'n/a', 'n/a', 'n/a',
                      'Ergonomic Footrest', 'Furniture', 39.00, 1)`);
  await show(`SELECT count(DISTINCT order_id) AS orders_now FROM staging.flat_sales`);
  await client.query("ROLLBACK");

  title("3. DELETE anomaly: deleting a sale deletes the facts that only it carried");
  console.log("Before: Juniper Craft Studio and Desk Mat XL are each known from exactly one order.");
  await show(`SELECT count(DISTINCT customer_name) AS customers, count(DISTINCT product_name) AS product_names
              FROM staging.flat_sales`);
  console.log("\nThat order is cancelled and its rows are deleted:");
  await client.query("BEGIN");
  await show(`DELETE FROM staging.flat_sales
              WHERE order_id = (SELECT order_id FROM staging.flat_sales
                                WHERE customer_name = 'Juniper Craft Studio')`);
  await show(`SELECT count(DISTINCT customer_name) AS customers, count(DISTINCT product_name) AS product_names,
                     count(*) FILTER (WHERE customer_name = 'Juniper Craft Studio') AS juniper_rows,
                     count(*) FILTER (WHERE product_name = 'Desk Mat XL') AS desk_mat_rows
              FROM staging.flat_sales`);
  console.log("The customer and the product are gone from the data, along with the order.");
  await client.query("ROLLBACK");

  title("4. First normal form: several products in one cell");
  await show(`SELECT row_id, order_id, product_name, product_price, quantity
              FROM staging.flat_sales WHERE product_name LIKE '%,%' ORDER BY row_id`);
  console.log("\nHow many times was 'Lunch Box Set' sold? Exact match versus a text search:");
  await show(`SELECT count(*) FILTER (WHERE product_name = 'Lunch Box Set') AS exact_match,
                     count(*) FILTER (WHERE product_name LIKE '%Lunch Box Set%') AS text_search
              FROM staging.flat_sales`);
  console.log("The two answers differ, and neither is what a report needs: one number per product.");
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
