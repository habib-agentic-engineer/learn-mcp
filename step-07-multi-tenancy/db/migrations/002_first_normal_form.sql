-- 002: first normal form (1NF).
--
-- THE RULE. Every cell holds ONE value, there are no repeating groups, and
-- every row can be told apart by a key.
--
-- WHAT BREAKS IT. staging.flat_sales.product_name. Six rows hold two products
-- in one cell ("Lunch Box Set, Non-stick Pan 28cm"), with one price that is
-- really the two prices added together. You cannot count, price or group a
-- product that is hiding inside a text string. (The sheet's only "key" is the
-- row number, which says nothing about the sale itself.)
--
-- THE FIX. One product per row, so the row now means "this product on this
-- order", and that pair is the key: (org_id, order_id, product_name).
--
-- The intermediate designs live in the "nf" schema, so you can query every
-- stage and see what each rule changed. The final tables are in migration 004.

CREATE SCHEMA IF NOT EXISTS nf;

CREATE TABLE nf.sales_1nf (
  org_id           text          NOT NULL,
  order_id         text          NOT NULL,
  order_date       date          NOT NULL,
  customer_name    text          NOT NULL,
  customer_email   text          NOT NULL,
  customer_city    text          NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  product_price    numeric(10,2) NOT NULL CHECK (product_price >= 0),
  quantity         integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, product_name)
);

-- Split "A, B" into two rows. A split row cannot use the added-up price, so each
-- product takes its own price from the nearest sale of that product on its own
-- (a cell with one product), by date. Rows that were already fine pass through.
INSERT INTO nf.sales_1nf
  (org_id, order_id, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, product_price, quantity)
SELECT
  f.org_id, f.order_id, f.order_date, f.customer_name, f.customer_email, f.customer_city,
  one.name,
  CASE WHEN f.product_name = one.name THEN f.product_category ELSE ref.product_category END,
  CASE WHEN f.product_name = one.name THEN f.product_price     ELSE ref.product_price     END,
  f.quantity
FROM staging.flat_sales f
CROSS JOIN LATERAL (
  SELECT btrim(part) AS name FROM regexp_split_to_table(f.product_name, ',') AS part
) one
LEFT JOIN LATERAL (
  SELECT s.product_category, s.product_price
  FROM staging.flat_sales s
  WHERE s.org_id = f.org_id AND s.product_name = one.name
  ORDER BY abs(s.order_date - f.order_date), s.row_id
  LIMIT 1
) ref ON f.product_name <> one.name;
