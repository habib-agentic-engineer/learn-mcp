-- 005: the role the Worker connects as.
--
-- LEAST PRIVILEGE. The owner role runs migrations. This role only does what the
-- tools need: read the sales tables, and add orders. No UPDATE, DELETE,
-- TRUNCATE or schema changes.
--
-- CREATED WITH SQL, NOT IN THE NEON CONSOLE. A role made in the console or API
-- joins neon_superuser, which has BYPASSRLS and would skip every policy.
--
-- NO PASSWORD HERE. This file is committed to a public fork. It cannot sign in
-- until `npm run db:connector` sets a password from the git-ignored side.

DO $$
BEGIN
  -- Roles are shared by every database on a branch, so it may already exist.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_connector') THEN
    CREATE ROLE app_connector NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public, staging TO app_connector;
GRANT SELECT ON public.categories, public.products, public.customers,
                public.orders, public.order_items, staging.flat_sales TO app_connector;
GRANT INSERT ON public.orders, public.order_items TO app_connector;
