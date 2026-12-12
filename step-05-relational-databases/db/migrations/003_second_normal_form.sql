-- 003: second normal form (2NF).
--
-- THE RULE. The table is in 1NF, and every column that is not part of the key
-- depends on the WHOLE key, not on part of it. (It only matters when the key is
-- made of several columns, as it is here.)
--
-- WHAT BREAKS IT. The key of nf.sales_1nf is (org_id, order_id, product_name).
-- Two groups of columns depend on only PART of it:
--   * order_date, customer_name, customer_email, customer_city depend on the
--     ORDER alone. An order has one date and one customer, however many
--     products it holds, yet the sheet repeats them on every line.
--   * product_category depends on the PRODUCT alone. Every sale of a Laptop
--     Stand repeats "Accessories".
-- product_price and quantity depend on the whole key: they describe THIS
-- product on THIS order. The price is kept here, not moved to the product,
-- because the same product sold at different prices on different dates (see
-- migration 004 and the README's "copy on purpose").
--
-- THE FIX. Split into three tables, one per thing the key was mixing up:
-- orders (key: the order), products (key: the product), order lines (key: both).
--
-- GROUP BY below is a safety check, not just a way to remove duplicates. If a
-- fact that should depend on the order alone had two different values inside
-- one order, the primary key would reject the insert and show us the conflict
-- instead of silently picking one.

CREATE TABLE nf.orders_2nf (
  org_id         text NOT NULL,
  order_id       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

INSERT INTO nf.orders_2nf
SELECT org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM nf.sales_1nf
GROUP BY org_id, order_id, order_date, customer_name, customer_email, customer_city;

CREATE TABLE nf.products_2nf (
  org_id           text NOT NULL,
  product_name     text NOT NULL,
  product_category text NOT NULL,
  PRIMARY KEY (org_id, product_name)
);

INSERT INTO nf.products_2nf
SELECT org_id, product_name, product_category
FROM nf.sales_1nf
GROUP BY org_id, product_name, product_category;

CREATE TABLE nf.order_items_2nf (
  org_id       text          NOT NULL,
  order_id     text          NOT NULL,
  product_name text          NOT NULL,
  unit_price   numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity     integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, product_name),
  FOREIGN KEY (org_id, order_id)     REFERENCES nf.orders_2nf   (org_id, order_id),
  FOREIGN KEY (org_id, product_name) REFERENCES nf.products_2nf (org_id, product_name)
);

INSERT INTO nf.order_items_2nf
SELECT org_id, order_id, product_name, product_price, quantity
FROM nf.sales_1nf;
