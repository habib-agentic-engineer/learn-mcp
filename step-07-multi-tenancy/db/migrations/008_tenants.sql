-- 008: the registry of which isolation tier each company is on.
--
-- Only the copy in the SHARED database is used. The file also runs on dedicated
-- databases, so every database has the same schema.
--
-- A company with no row is on the shared tier. An enterprise row must name the
-- Hyperdrive binding of its own database, and a shared row must name none.
--
-- The connector may only read its own row (row-level security, as in 007). Only
-- an operator, with the owner's connection, can change a company's tier.

CREATE TABLE public.tenants (
  org_id           text PRIMARY KEY,
  tier             text NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  database_binding text CHECK (database_binding ~ '^HYPERDRIVE_[A-Z0-9_]+$'),
  CHECK ((tier = 'enterprise') = (database_binding IS NOT NULL))
);

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON public.tenants FOR ALL TO public
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON public.tenants FROM CURRENT_USER;

GRANT SELECT ON public.tenants TO app_connector;
