// The query behind list_orders. Same rules as sales-questions.ts: $1 is the
// company from the verified identity, every join includes org_id, and every
// value the model sends is a parameter. A filter that is not used is NULL.
//
//   $2 from date   $3 to date   $4 customer   $5 product
//   $6, $7 the last order of the previous page (date, id)   $8 page size + 1
//
// KEYSET PAGINATION. The next page starts after the last row seen, not at an
// OFFSET: a new order arriving between two calls cannot repeat or skip a row,
// and page 100 costs the same as page 1.
//
// position() rather than LIKE, so "%" and "_" in a name are just characters.
export const LIST_ORDERS_SQL = `
  SELECT o.order_id::text AS order_id, o.order_number,
         to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
         cu.name AS customer, cu.email AS customer_email,
         round(sum(i.quantity * i.unit_price), 2)::float8 AS total,
         string_agg(i.quantity || ' x ' || p.name || ' @ ' || i.unit_price, ', ' ORDER BY i.line_no) AS items
  FROM orders o
  JOIN customers   cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
  JOIN order_items i  ON i.org_id  = o.org_id AND i.order_id     = o.order_id
  JOIN products    p  ON p.org_id  = i.org_id AND p.product_id   = i.product_id
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
    AND ($4::text IS NULL OR position(lower($4) in lower(cu.name)) > 0 OR lower(cu.email) = lower($4))
    AND ($5::text IS NULL OR EXISTS (
          SELECT 1 FROM order_items fi
          JOIN products fp ON fp.org_id = fi.org_id AND fp.product_id = fi.product_id
          WHERE fi.org_id = $1 AND fi.order_id = o.order_id AND position(lower($5) in lower(fp.name)) > 0))
    AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::bigint))
  GROUP BY o.order_id, o.order_number, o.order_date, cu.name, cu.email
  ORDER BY o.order_date DESC, o.order_id DESC
  LIMIT $8`;
