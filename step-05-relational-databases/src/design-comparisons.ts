// What compare_designs can compare. Each comparison asks ONE question twice:
// once of the flat spreadsheet table and once of the normalized tables. Both
// queries return rows shaped { key, value }, so the tool can line them up and
// report exactly where the two designs disagree.
//
// Same rules as sales-questions.ts: fixed SQL, $1 is the company taken from the
// verified identity, nothing from the model is ever placed inside the SQL text.

export const COMPARISON_IDS = ["customer_cities", "units_sold_per_product", "total_revenue", "product_count"] as const;
export type ComparisonId = (typeof COMPARISON_IDS)[number];

export interface ComparisonDef {
  description: string;
  flatSql: string;
  normalizedSql: string;
  /** Why the designs differ here, said once, in plain words. Shown only when they do. */
  whenDifferent: string;
  /** Said when they agree, so a model does not invent a problem. */
  whenSame: string;
}

export const COMPARISONS: Record<ComparisonId, ComparisonDef> = {
  customer_cities: {
    description: "Which city is each customer in? The flat sheet repeats the city on every row, so a moved customer can have two.",
    flatSql: `
      SELECT customer_name AS key,
             string_agg(DISTINCT customer_city, ' / ' ORDER BY customer_city) AS value
      FROM staging.flat_sales WHERE org_id = $1
      GROUP BY customer_name ORDER BY customer_name`,
    normalizedSql: `
      SELECT name AS key, city AS value FROM customers WHERE org_id = $1 ORDER BY name`,
    whenDifferent:
      "UPDATE ANOMALY. In the flat sheet a customer's city is typed again on every order line, so after a move some rows were corrected and others were not, and the same customer shows two cities. In the normalized design the city is stored once, on the customer, so there is nothing to disagree with.",
    whenSame: "Every customer has one city in both designs.",
  },

  units_sold_per_product: {
    description: "How many units of each product were sold? The flat sheet has cells that hold two products at once.",
    flatSql: `
      SELECT product_name AS key, sum(quantity)::text AS value
      FROM staging.flat_sales WHERE org_id = $1
      GROUP BY product_name ORDER BY product_name`,
    normalizedSql: `
      SELECT p.name AS key, sum(i.quantity)::text AS value
      FROM order_items i
      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      WHERE i.org_id = $1
      GROUP BY p.name ORDER BY p.name`,
    whenDifferent:
      "FIRST NORMAL FORM. Some flat rows put two products in one cell (for example 'Lunch Box Set, Non-stick Pan 28cm'), so those sales are counted under a made-up product name and are missing from each real product's total. In the normalized design every order line holds exactly one product.",
    whenSame: "Both designs count the same units for every product.",
  },

  total_revenue: {
    description: "What is the total revenue? A sanity check: a correct normalization must not change this number.",
    flatSql: `SELECT 'total revenue' AS key, round(sum(product_price * quantity), 2)::text AS value FROM staging.flat_sales WHERE org_id = $1`,
    normalizedSql: `SELECT 'total revenue' AS key, round(sum(unit_price * quantity), 2)::text AS value FROM order_items WHERE org_id = $1`,
    whenDifferent: "The totals disagree: data was lost or changed when the sheet was split into tables. That would be a bug in a migration.",
    whenSame:
      "The totals match. Normalizing changes where each fact is stored, not what the facts add up to. This is the check that a migration lost nothing.",
  },

  product_count: {
    description: "How many different products are there? The flat sheet counts product NAMES, including made-up combined ones.",
    flatSql: `SELECT 'different products' AS key, count(DISTINCT product_name)::text AS value FROM staging.flat_sales WHERE org_id = $1`,
    normalizedSql: `SELECT 'different products' AS key, count(*)::text AS value FROM products WHERE org_id = $1`,
    whenDifferent:
      "FIRST NORMAL FORM. The flat sheet counts every distinct text in the product column, so a cell holding two products counts as one extra, fictional product. The products table holds each real product once.",
    whenSame: "Both designs count the same number of products.",
  },
};
