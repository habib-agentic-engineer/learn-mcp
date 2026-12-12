-- 001: the flat sales spreadsheet, loaded as it arrived.
--
-- Stockroom's customers keep their sales history in one big sheet: one row per
-- ORDER LINE, with the customer's details and the product's details typed again
-- on every row. This migration loads that sheet into a "staging" schema so we
-- can see exactly what is wrong with it. Migrations 002 onward fix it, one
-- normal form at a time. The staging table stays afterwards, because the
-- compare_designs tool runs the same question against both designs.
--
-- The data is generated, not typed, so every learner gets identical rows. It is
-- deliberately messy. What is planted, and why:
--   * 3 customers moved on 2025-07-01, but only about half of their later rows
--     were updated, so each of them has TWO cities      -> update anomaly
--   * 1 customer (Juniper Craft Studio) and 1 product (Desk Mat XL) appear in
--     exactly one order                                  -> delete anomaly
--   * every column is NOT NULL, so a product or customer cannot be recorded
--     without an order line                              -> insert anomaly
--   * 6 rows put two products in one cell ("A, B")       -> breaks 1NF
--   * 2 products changed price on 2025-06-01, so the same product has two
--     prices (a real price history, which we keep on purpose in 005)
--
-- org_id says which company owns each row (step 4's tenant). These rows belong
-- to the demo company 'org_demo'. Row-level security arrives in step 6.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  row_id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, -- the spreadsheet row number
  org_id           text          NOT NULL,
  order_id         text          NOT NULL,
  order_date       date          NOT NULL,
  customer_name    text          NOT NULL,
  customer_email   text          NOT NULL,
  customer_city    text          NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  product_price    numeric(10,2) NOT NULL,
  quantity         integer       NOT NULL CHECK (quantity > 0)
);

WITH customers(idx, name, city, new_city) AS (
  VALUES
    (1,  'Harbor Hardware',          'Karachi',    NULL),
    (2,  'Summit Outdoor Supply',    'Lahore',     NULL),
    (3,  'Greenleaf Grocers',        'Islamabad',  NULL),
    (4,  'Pioneer Office Mart',      'Faisalabad', NULL),
    (5,  'Crescent Electronics',     'Karachi',    'Lahore'),     -- moved
    (6,  'Bluebird Stationers',      'Multan',     NULL),
    (7,  'Northgate Trading',        'Peshawar',   NULL),
    (8,  'Riverside Pharmacy Supply','Rawalpindi', NULL),
    (9,  'Oakwood Furniture',        'Lahore',     NULL),
    (10, 'Sunrise Mini Mart',        'Karachi',    NULL),
    (11, 'Metro Wholesale',          'Islamabad',  NULL),
    (12, 'Zenith Appliances',        'Lahore',     'Islamabad'),  -- moved
    (13, 'Falcon Auto Parts',        'Quetta',     NULL),
    (14, 'Orchard Fresh Foods',      'Sialkot',    NULL),
    (15, 'Delta Tools',              'Gujranwala', NULL),
    (16, 'Pearl Gift Shop',          'Karachi',    NULL),
    (17, 'Lakeview Books',           'Islamabad',  NULL),
    (18, 'Silverline Telecom',       'Lahore',     NULL),
    (19, 'Coastal Traders',          'Karachi',    NULL),
    (20, 'Maple Kitchenware',        'Hyderabad',  NULL),
    (21, 'Anchor Packaging',         'Karachi',    NULL),
    (22, 'Evergreen Garden Centre',  'Rawalpindi', NULL),
    (23, 'Redwood Sports',           'Lahore',     'Karachi'),    -- moved
    (24, 'Horizon Toys',             'Faisalabad', NULL),
    (25, 'Atlas Paints',             'Multan',     NULL),
    (26, 'Cedar Linens',             'Lahore',     NULL),
    (27, 'Beacon Pet Supplies',      'Islamabad',  NULL),
    (28, 'Quartz Jewellers',         'Karachi',    NULL),
    (29, 'Ironwood Hardware',        'Peshawar',   NULL),
    (30, 'Sapphire Cosmetics',       'Lahore',     NULL),
    (31, 'Keystone Plumbing',        'Sukkur',     NULL),
    (32, 'Willow Baby Store',        'Islamabad',  NULL),
    (33, 'Trident Marine Supplies',  'Karachi',    NULL),
    (34, 'Nova Mobile Accessories',  'Lahore',     NULL),
    (35, 'Prairie Seeds Co',         'Bahawalpur', NULL),
    (36, 'Lantern Lighting',         'Karachi',    NULL),
    (37, 'Granite Building Supplies','Rawalpindi', NULL),
    (38, 'Thistle Tea House',        'Lahore',     NULL),
    (39, 'Compass Travel Goods',     'Islamabad',  NULL),
    (40, 'Ember Barbecue Supplies',  'Karachi',    NULL),
    (41, 'Juniper Craft Studio',     'Murree',     NULL)          -- one order only
),
products(idx, name, category, price, new_price) AS (
  VALUES
    (1,  'USB-C Cable 1m',        'Accessories', 8.50,   NULL),
    (2,  'Wireless Mouse',        'Accessories', 18.00,  NULL),
    (3,  'Laptop Stand',          'Accessories', 32.00,  36.00),  -- price rose
    (4,  'Mechanical Keyboard',   'Accessories', 65.00,  NULL),
    (5,  '27-inch Monitor',       'Displays',    220.00, NULL),
    (6,  '24-inch Monitor',       'Displays',    150.00, NULL),
    (7,  'HDMI Cable 2m',         'Accessories', 9.75,   NULL),
    (8,  'Webcam HD',             'Accessories', 42.00,  NULL),
    (9,  'Desk Lamp LED',         'Lighting',    24.00,  27.00),  -- price rose
    (10, 'Floor Lamp',            'Lighting',    58.00,  NULL),
    (11, 'A4 Paper Ream',         'Stationery',  6.20,   NULL),
    (12, 'Ballpoint Pens (50)',   'Stationery',  11.00,  NULL),
    (13, 'Stapler Heavy Duty',    'Stationery',  14.50,  NULL),
    (14, 'Filing Cabinet',        'Furniture',   120.00, NULL),
    (15, 'Office Chair',          'Furniture',   135.00, NULL),
    (16, 'Standing Desk',         'Furniture',   340.00, NULL),
    (17, 'Thermos Flask 1L',      'Kitchen',     16.00,  NULL),
    (18, 'Lunch Box Set',         'Kitchen',     12.50,  NULL),
    (19, 'Non-stick Pan 28cm',    'Kitchen',     28.00,  NULL),
    (20, 'Electric Kettle',       'Kitchen',     31.00,  NULL),
    (21, 'Cordless Drill',        'Tools',       89.00,  NULL),
    (22, 'Screwdriver Set',       'Tools',       19.50,  NULL),
    (23, 'Tape Measure 5m',       'Tools',       7.25,   NULL),
    (24, 'Work Gloves',           'Tools',       5.50,   NULL),
    (25, 'Packing Tape (6 rolls)','Packaging',   9.00,   NULL),
    (26, 'Desk Mat XL',           'Accessories', 21.00,  NULL)    -- sold once
),
-- 600 orders spread over 2025, plus one special order (601) for the one-off
-- customer and product. The arithmetic only spreads orders around evenly. It is
-- deterministic: the same migration always loads the same rows.
orders(n, cidx, d) AS (
  SELECT n, ((n * 17) % 40) + 1, DATE '2025-01-01' + ((n * 37) % 365)
  FROM generate_series(1, 600) AS n
  UNION ALL
  SELECT 601, 41, DATE '2025-10-15'
),
-- 1 to 4 lines per order; order 601 has one line, for the one-off product.
lines(n, cidx, d, k, pidx, qty) AS (
  SELECT o.n, o.cidx, o.d, k,
         CASE WHEN o.n = 601 THEN 26 ELSE ((o.n * 13 + k * 29) % 25) + 1 END,
         1 + (o.n * k) % 5
  FROM orders o
  CROSS JOIN LATERAL generate_series(1, CASE WHEN o.n = 601 THEN 1 ELSE 1 + o.n % 4 END) AS k
)
INSERT INTO staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city,
   product_name, product_category, product_price, quantity)
SELECT
  'org_demo',
  'SO-' || (1000 + l.n),
  l.d,
  c.name,
  'orders@' || lower(regexp_replace(c.name, '[^A-Za-z]', '', 'g')) || '.example',
  -- A move was only half-updated in the sheet: after the move, about half of
  -- the customer's orders got the new city and the rest still show the old one.
  -- (n / 40) alternates between a customer's successive orders, because each
  -- customer's order numbers are 40 apart.
  CASE WHEN c.new_city IS NOT NULL AND l.d >= DATE '2025-07-01' AND (l.n / 40) % 2 = 0
       THEN c.new_city ELSE c.city END,
  -- Six rows (orders 1, 101, ... 501, first line) cram two products in a cell.
  CASE WHEN l.n % 100 = 1 AND l.n <= 501 AND l.k = 1
       THEN p.name || ', ' || p2.name ELSE p.name END,
  p.category,
  CASE WHEN l.n % 100 = 1 AND l.n <= 501 AND l.k = 1
       THEN p.price + p2.price
       WHEN p.new_price IS NOT NULL AND l.d >= DATE '2025-06-01'
       THEN p.new_price ELSE p.price END,
  l.qty
FROM lines l
JOIN customers c  ON c.idx  = l.cidx
JOIN products  p  ON p.idx  = l.pidx
LEFT JOIN products p2 ON p2.idx = (l.pidx % 25) + 1
ORDER BY l.d, l.n, l.k;
