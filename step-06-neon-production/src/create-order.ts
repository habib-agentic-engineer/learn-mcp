import type { Client } from "pg";

// Writes one order and its lines. Run it inside a transaction: every check and
// both inserts succeed together or not at all. $1 is always the company from the
// verified identity. Prices come from the catalogue, never from the caller.

export interface OrderRequest {
  requestKey: string;
  customerEmail: string;
  lines: { product: string; quantity: number }[];
}

export interface CreatedOrder {
  order_number: string;
  order_date: string;
  customer: string;
  customer_email: string;
  total: number;
  lines: { product: string; quantity: number; unit_price: number }[];
}

export type CreateResult =
  | { ok: true; replayed: boolean; order: CreatedOrder }
  | { ok: false; reason: string };

// The same order written another way (capitals, line order) has the same
// fingerprint.
async function fingerprint(request: OrderRequest): Promise<string> {
  const canonical = JSON.stringify([
    request.customerEmail.toLowerCase(),
    request.lines.map((l) => [l.product.toLowerCase(), l.quantity]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function readOrder(client: Client, orgId: string, orderId: string): Promise<CreatedOrder> {
  const head = await client.query<Omit<CreatedOrder, "lines" | "total">>(
    `SELECT o.order_number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
            cu.name AS customer, cu.email AS customer_email
     FROM orders o JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
     WHERE o.org_id = $1 AND o.order_id = $2`,
    [orgId, orderId],
  );
  const lines = await client.query<CreatedOrder["lines"][number]>(
    `SELECT p.name AS product, i.quantity, i.unit_price::float8 AS unit_price
     FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
     WHERE i.org_id = $1 AND i.order_id = $2 ORDER BY i.line_no`,
    [orgId, orderId],
  );
  const total = lines.rows.reduce((sum, l) => sum + l.quantity * l.unit_price, 0);
  return { ...head.rows[0]!, total: Math.round(total * 100) / 100, lines: lines.rows };
}

export async function createOrder(client: Client, orgId: string, request: OrderRequest): Promise<CreateResult> {
  // One order at a time per company, until this transaction ends. It stops two
  // calls from taking the same order number, or both missing the same key.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [orgId]);

  const hash = await fingerprint(request);
  const existing = await client.query<{ order_id: string; request_hash: string }>(
    "SELECT order_id::text AS order_id, request_hash FROM orders WHERE org_id = $1 AND request_key = $2",
    [orgId, request.requestKey],
  );
  const before = existing.rows[0];
  if (before) {
    if (before.request_hash !== hash) {
      return { ok: false, reason: "That request_key was already used for a different order. Use a new request_key for a new order." };
    }
    return { ok: true, replayed: true, order: await readOrder(client, orgId, before.order_id) };
  }

  const customer = await client.query<{ customer_id: string }>(
    "SELECT customer_id::text AS customer_id FROM customers WHERE org_id = $1 AND lower(email) = lower($2)",
    [orgId, request.customerEmail],
  );
  if (customer.rows.length !== 1) {
    return { ok: false, reason: "No customer has that email. Use list_orders with part of the customer's name to find the exact email." };
  }

  const wanted = request.lines.map((l) => l.product.toLowerCase());
  if (new Set(wanted).size !== wanted.length) {
    return { ok: false, reason: "A product appears on two lines. Put it on one line with the combined quantity." };
  }
  const found = await client.query<{ product_id: string; key: string }>(
    "SELECT product_id::text AS product_id, lower(name) AS key FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])",
    [orgId, wanted],
  );
  const products = new Map(found.rows.map((p) => [p.key, p]));
  const unknown = request.lines.filter((l) => !products.has(l.product.toLowerCase())).map((l) => `"${l.product}"`);
  if (unknown.length > 0) {
    return {
      ok: false,
      reason: `Unknown product(s): ${unknown.join(", ")}. Use the exact product name. get_sales_summary with group_by "product" lists names.`,
    };
  }

  const order = await client.query<{ order_id: string }>(
    `INSERT INTO orders (org_id, order_number, customer_id, order_date, request_key, request_hash)
     SELECT $1, 'SO-' || (COALESCE(max(substring(order_number FROM '^SO-([0-9]+)$')::bigint), 1000) + 1),
            $2::bigint, CURRENT_DATE, $3, $4
     FROM orders WHERE org_id = $1
     RETURNING order_id::text AS order_id`,
    [orgId, customer.rows[0]!.customer_id, request.requestKey, hash],
  );
  const orderId = order.rows[0]!.order_id;

  // All lines in one statement: one round trip, and the company lock is held
  // for less time.
  await client.query(
    `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
     SELECT $1, $2::bigint, t.line_no, p.product_id, t.quantity, p.list_price
     FROM unnest($3::bigint[], $4::int[]) WITH ORDINALITY AS t(product_id, quantity, line_no)
     JOIN products p ON p.org_id = $1 AND p.product_id = t.product_id`,
    [
      orgId,
      orderId,
      request.lines.map((l) => products.get(l.product.toLowerCase())!.product_id),
      request.lines.map((l) => l.quantity),
    ],
  );
  return { ok: true, replayed: false, order: await readOrder(client, orgId, orderId) };
}
