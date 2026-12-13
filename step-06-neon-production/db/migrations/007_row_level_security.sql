-- 007: row-level security on every table that holds company data.
--
-- The tools already filter by org_id. This is the second guard: if a query
-- forgets its filter, the database still shows only the current company's rows
-- (book lessons 19.8 and 19.9).
--
--   USING       which rows a query may see, update or delete
--   WITH CHECK  which rows it may write
--   FORCE       the policies apply to the table's owner too
--
-- No company set means current_setting() is null (or '' after an earlier
-- transaction), which equals no org_id: the query sees nothing.
--
-- NOTE FOR NEON. The owner role neondb_owner has BYPASSRLS, which beats FORCE.
-- That is why the seed and migration scripts still work, and why the Worker must
-- never connect as the owner.
--
-- TRUNCATE ignores row-level security, so nobody keeps the right to it. The
-- connector never had it, and the owner gives it up here.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.categories', 'public.products', 'public.customers', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'nf.sales_1nf', 'nf.orders_2nf', 'nf.products_2nf', 'nf.order_items_2nf'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY company_rows ON %s FOR ALL TO public
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM CURRENT_USER', t);
  END LOOP;
END
$$;
