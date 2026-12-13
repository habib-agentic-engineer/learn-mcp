-- 004: third normal form (3NF), and the final tables.
--
-- THE RULE. The table is in 2NF, and no non-key column depends on ANOTHER
-- non-key column. Each fact is stored once, in the table it describes.
--
-- WHAT BREAKS IT.
--   * nf.orders_2nf: customer_email and customer_city depend on the CUSTOMER
--     (customer_name), not on the order. The key is order_id, so the chain is
--     order_id -> customer_name -> city. A customer with 15 orders has their
--     city written 15 times. That is the update anomaly you saw in staging.
--   * nf.products_2nf: product_category is a fact about the CATEGORY. The
--     product only points at it. Categories get their own table so that
--     renaming one is one change, and a category can exist before it has
--     products.
--
-- THE FIX. customers and categories become tables of their own, and orders and
-- products point at them with foreign keys.
--
-- THE COPY WE KEEP ON PURPOSE. order_items.unit_price is the price the customer
-- paid, and products.list_price is today's catalogue price. The same fact in two
-- places looks like a 3NF violation, but they are different facts: a sale price
-- must never change when the catalogue price does. Laptop Stand rose from 32 to
-- 36 in June, and January's sales must still say 32.
--
-- COMPANY IN EVERY KEY. Every table carries org_id, every primary key starts
-- with it, and every foreign key includes it. A row therefore cannot point at
-- another company's row: the database itself refuses (book lesson 19.7). The
-- row-level security that enforces the same rule on reads arrives in step 6.
--
-- A DECISION THE DATA FORCED. In the sheet three customers have two cities
-- (see staging). A customers table holds one city per customer, so a person
-- has to choose. The rule used here: a customer's city is the city on their
-- first order, UNLESS a later order shows a different city, in which case it is
-- the newest city that differs from the first. Why not simply "the most recent
-- order"? Because the sheet was only half-updated after each move, so the
-- newest row can be a stale one (Redwood Sports would be put back in Lahore).
-- A changed value means someone learned of the move; a stale value is just a
-- row nobody edited. Normalizing does not invent the truth: it shows you where
-- the sheet contradicted itself and makes you write the rule down.

CREATE TABLE categories (
  org_id      text   NOT NULL,
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (btrim(name) <> ''),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id      text          NOT NULL,
  product_id  bigint        GENERATED ALWAYS AS IDENTITY,
  category_id bigint        NOT NULL,
  name        text          NOT NULL CHECK (btrim(name) <> ''),
  list_price  numeric(10,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE customers (
  org_id      text   NOT NULL,
  customer_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text   NOT NULL CHECK (btrim(name) <> ''),
  email       text   NOT NULL CHECK (email LIKE '%_@_%'),
  city        text   NOT NULL CHECK (btrim(city) <> ''),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE orders (
  org_id       text   NOT NULL,
  order_id     bigint GENERATED ALWAYS AS IDENTITY,
  order_number text   NOT NULL,      -- the sheet's own number, "SO-1001"
  customer_id  bigint NOT NULL,
  order_date   date   NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_number),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     text          NOT NULL,
  order_id   bigint        NOT NULL,
  line_no    integer       NOT NULL CHECK (line_no > 0),
  product_id bigint        NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity > 0),
  unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),   -- the copy on purpose
  PRIMARY KEY (org_id, order_id, line_no),
  UNIQUE (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id)   REFERENCES orders   (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Foreign keys do not create indexes in Postgres. These make the joins the
-- tools run (customer -> orders, product -> items) fast.
CREATE INDEX orders_customer_idx      ON orders      (org_id, customer_id);
CREATE INDEX orders_date_idx          ON orders      (org_id, order_date);
CREATE INDEX order_items_product_idx  ON order_items (org_id, product_id);
CREATE INDEX products_category_idx    ON products    (org_id, category_id);

-- Move the data, parents before children, so each foreign key has its target.

INSERT INTO categories (org_id, name)
SELECT org_id, product_category FROM nf.products_2nf
GROUP BY org_id, product_category
ORDER BY org_id, product_category;

-- list_price is the price on the product's most recent sale.
INSERT INTO products (org_id, category_id, name, list_price)
SELECT p.org_id, c.category_id, p.product_name,
       (SELECT oi.unit_price
          FROM nf.order_items_2nf oi
          JOIN nf.orders_2nf o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
         WHERE oi.org_id = p.org_id AND oi.product_name = p.product_name
         ORDER BY o.order_date DESC, o.order_id DESC
         LIMIT 1)
FROM nf.products_2nf p
JOIN categories c ON c.org_id = p.org_id AND c.name = p.product_category
ORDER BY p.org_id, p.product_name;

-- One row per customer. The city follows the rule in the header: the newest city
-- that differs from the customer's first one, else the first one.
INSERT INTO customers (org_id, name, email, city)
SELECT first.org_id, first.customer_name, first.customer_email,
       COALESCE(changed.customer_city, first.customer_city)
FROM (
  SELECT DISTINCT ON (org_id, customer_email)
         org_id, customer_name, customer_email, customer_city
  FROM nf.orders_2nf
  ORDER BY org_id, customer_email, order_date, order_id
) first
LEFT JOIN LATERAL (
  SELECT o.customer_city
  FROM nf.orders_2nf o
  WHERE o.org_id = first.org_id AND o.customer_email = first.customer_email
    AND o.customer_city <> first.customer_city
  ORDER BY o.order_date DESC, o.order_id DESC
  LIMIT 1
) changed ON true
ORDER BY first.org_id, first.customer_name;

INSERT INTO orders (org_id, order_number, customer_id, order_date)
SELECT o.org_id, o.order_id, c.customer_id, o.order_date
FROM nf.orders_2nf o
JOIN customers c ON c.org_id = o.org_id AND c.email = o.customer_email
ORDER BY o.order_date, o.order_id;

INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT oi.org_id, o.order_id,
       row_number() OVER (PARTITION BY oi.org_id, oi.order_id ORDER BY oi.product_name),
       p.product_id, oi.quantity, oi.unit_price
FROM nf.order_items_2nf oi
JOIN orders   o ON o.org_id = oi.org_id AND o.order_number = oi.order_id
JOIN products p ON p.org_id = oi.org_id AND p.name = oi.product_name;
