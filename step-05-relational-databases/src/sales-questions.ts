// The ten business questions answer_business_question can answer. Each one is a
// fixed query that a person wrote and reviewed. The model chooses WHICH question
// (an enum) and fills in a few typed parameters; it never writes SQL, so it can
// only ever read what these queries read.
//
// Rules every query here follows, and tests check:
//   * $1 is always the company, taken from the verified identity. Every table
//     in the query is filtered by it (and every join includes org_id), so one
//     company's question cannot see another company's rows.
//   * Other parameters are numbered in the order of `params`: $2, $3, ...
//   * Money is rounded and returned as numbers, counts as integers, dates as text.
//   * Top-N questions ask for LIMIT + 1 rows, so the tool can say "there were more".

export const QUESTION_IDS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "repeat_customers",
  "slowest_products",
  "quiet_customers",
  "price_changes",
] as const;
export type QuestionId = (typeof QUESTION_IDS)[number];

export type QuestionParam = "limit" | "month";

export interface QuestionDef {
  /** Shown to the model: what it answers, in business words. */
  description: string;
  /** Which optional inputs the query uses, in placeholder order after $1. */
  params: QuestionParam[];
  sql: string;
}

const MONTH_FILTER = `($MONTH::text IS NULL OR to_char(o.order_date, 'YYYY-MM') = $MONTH)`;

// $LIMIT / $MONTH are replaced by the real placeholder numbers below, so the
// order of `params` is the only place the numbering is decided.
function build(def: QuestionDef): QuestionDef {
  const number = (p: QuestionParam) => `$${def.params.indexOf(p) + 2}`;
  const sql = def.sql
    .replaceAll("$MONTH_FILTER", MONTH_FILTER)
    .replaceAll("$MONTH", def.params.includes("month") ? number("month") : "$MONTH")
    .replaceAll("$LIMIT", def.params.includes("limit") ? number("limit") : "$LIMIT");
  if (sql.includes("$MONTH") || sql.includes("$LIMIT")) throw new Error("A question uses a parameter it does not declare.");
  return { ...def, sql };
}

export const QUESTIONS: Record<QuestionId, QuestionDef> = {
  monthly_revenue: build({
    description: "Revenue, number of orders and units sold for each month, oldest first.",
    params: [],
    sql: `
      SELECT to_char(o.order_date, 'YYYY-MM') AS month,
             count(DISTINCT o.order_id)::int AS orders,
             sum(i.quantity)::int AS units,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
      FROM orders o
      JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY 1 ORDER BY 1`,
  }),

  top_products: build({
    description: "The products that earned the most revenue, best first. Optional: one month (YYYY-MM) and how many to show.",
    params: ["limit", "month"],
    sql: `
      SELECT p.name AS product, c.name AS category,
             sum(i.quantity)::int AS units,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
      FROM order_items i
      JOIN orders     o ON o.org_id = i.org_id AND o.order_id = i.order_id
      JOIN products   p ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE i.org_id = $1 AND $MONTH_FILTER
      GROUP BY p.name, c.name
      ORDER BY revenue DESC, product
      LIMIT $LIMIT + 1`,
  }),

  best_customers: build({
    description: "The customers who spent the most, best first. Optional: one month (YYYY-MM) and how many to show.",
    params: ["limit", "month"],
    sql: `
      SELECT cu.name AS customer, cu.city,
             count(DISTINCT o.order_id)::int AS orders,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
      FROM orders o
      JOIN customers   cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      JOIN order_items i  ON i.org_id  = o.org_id AND i.order_id     = o.order_id
      WHERE o.org_id = $1 AND $MONTH_FILTER
      GROUP BY cu.name, cu.city
      ORDER BY revenue DESC, customer
      LIMIT $LIMIT + 1`,
  }),

  revenue_by_category: build({
    description: "Revenue and units sold for each product category, biggest first. Optional: one month (YYYY-MM).",
    params: ["month"],
    sql: `
      SELECT c.name AS category,
             sum(i.quantity)::int AS units,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
      FROM order_items i
      JOIN orders     o ON o.org_id = i.org_id AND o.order_id = i.order_id
      JOIN products   p ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE i.org_id = $1 AND $MONTH_FILTER
      GROUP BY c.name
      ORDER BY revenue DESC, category`,
  }),

  revenue_by_city: build({
    description: "Revenue, customers and orders for each customer city, biggest first. Optional: one month (YYYY-MM).",
    params: ["month"],
    sql: `
      SELECT cu.city,
             count(DISTINCT cu.customer_id)::int AS customers,
             count(DISTINCT o.order_id)::int AS orders,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
      FROM orders o
      JOIN customers   cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      JOIN order_items i  ON i.org_id  = o.org_id AND i.order_id     = o.order_id
      WHERE o.org_id = $1 AND $MONTH_FILTER
      GROUP BY cu.city
      ORDER BY revenue DESC, city`,
  }),

  average_order_value: build({
    description: "How many orders there were, the total revenue and the average value of an order. Optional: one month (YYYY-MM).",
    params: ["month"],
    sql: `
      SELECT count(DISTINCT o.order_id)::int AS orders,
             round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue,
             round(sum(i.quantity * i.unit_price) / NULLIF(count(DISTINCT o.order_id), 0), 2)::float8 AS average_order_value
      FROM orders o
      JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      WHERE o.org_id = $1 AND $MONTH_FILTER`,
  }),

  repeat_customers: build({
    description: "How many customers ordered more than once, out of all customers who ordered, as a share.",
    params: [],
    sql: `
      WITH per_customer AS (
        SELECT customer_id, count(*) AS orders FROM orders WHERE org_id = $1 GROUP BY customer_id
      )
      SELECT count(*)::int AS customers_who_ordered,
             count(*) FILTER (WHERE orders > 1)::int AS repeat_customers,
             round(100.0 * count(*) FILTER (WHERE orders > 1) / NULLIF(count(*), 0), 1)::float8 AS repeat_share_percent
      FROM per_customer`,
  }),

  slowest_products: build({
    description: "The products that sold the fewest units, slowest first, including products that never sold. Optional: how many to show.",
    params: ["limit"],
    sql: `
      SELECT p.name AS product,
             COALESCE(sum(i.quantity), 0)::int AS units,
             COALESCE(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS revenue
      FROM products p
      LEFT JOIN order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.name
      ORDER BY units, product
      LIMIT $LIMIT + 1`,
  }),

  quiet_customers: build({
    description:
      "Customers whose last order was more than 60 days before the company's most recent order, quietest first. Measured from the latest order date in the data, not from today. Optional: how many to show.",
    params: ["limit"],
    sql: `
      WITH last_order AS (
        SELECT org_id, customer_id, max(order_date) AS last_order FROM orders WHERE org_id = $1 GROUP BY org_id, customer_id
      ), latest AS (
        SELECT max(order_date) AS day FROM orders WHERE org_id = $1
      )
      SELECT cu.name AS customer, cu.city,
             to_char(l.last_order, 'YYYY-MM-DD') AS last_order,
             (latest.day - l.last_order)::int AS days_quiet
      FROM customers cu
      JOIN last_order l ON l.org_id = cu.org_id AND l.customer_id = cu.customer_id
      CROSS JOIN latest
      WHERE cu.org_id = $1 AND latest.day - l.last_order > 60
      ORDER BY days_quiet DESC, customer
      LIMIT $LIMIT + 1`,
  }),

  price_changes: build({
    description:
      "Products that were sold at more than one price, with the lowest and highest price paid and today's catalogue price. Shows why each order line keeps its own price.",
    params: [],
    sql: `
      SELECT p.name AS product,
             min(i.unit_price)::float8 AS lowest_price_paid,
             max(i.unit_price)::float8 AS highest_price_paid,
             p.list_price::float8 AS catalogue_price
      FROM products p
      JOIN order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.name, p.list_price
      HAVING min(i.unit_price) <> max(i.unit_price)
      ORDER BY product`,
  }),
};

export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
