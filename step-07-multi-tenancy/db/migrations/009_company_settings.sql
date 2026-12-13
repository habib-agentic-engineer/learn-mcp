-- 009: each company's own settings. A company with no row uses the defaults in
-- src/settings.ts. Runs on every tenant database, so a company's settings live
-- with its data.

CREATE TABLE public.company_settings (
  org_id                  text PRIMARY KEY,
  currency                text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month int NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(12, 2) NOT NULL CHECK (sales_threshold >= 0),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY company_rows ON public.company_settings FOR ALL TO public
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON public.company_settings FROM CURRENT_USER;

-- The role check for changing settings is in the tool: the database cannot see
-- a person's role.
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO app_connector;
