-- 006: make creating an order safe to retry.
--
-- A tool call can succeed while its answer is lost, so the client calls again.
-- The caller sends a request_key with each new order. The same key means the
-- same order, and the UNIQUE constraint makes the database hold that promise.
-- request_hash is a fingerprint of what was asked, so a key reused for a
-- DIFFERENT order is refused instead of silently returning the old one.
--
-- Both are NULL for orders that did not come from create_order. NULLs do not
-- count as equal in a UNIQUE constraint.
ALTER TABLE orders
  ADD COLUMN request_key  text,
  ADD COLUMN request_hash text,
  ADD CONSTRAINT orders_request_key_unique UNIQUE (org_id, request_key);
