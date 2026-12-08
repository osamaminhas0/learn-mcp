-- 0007: which database each company lives in, and each company's own settings.
--
-- Both tables run in EVERY tenant database (the shared one and each dedicated
-- one), like every migration, so the schema never drifts between tiers.

-- tenants: one row per company that is NOT on the default shared tier.
-- No row means "shared, through the HYPERDRIVE binding". The tenant router reads
-- this from the SHARED database only (see src/tenant.ts); a dedicated database
-- has the table too, empty, because migrations are the same everywhere.
CREATE TABLE tenants (
  org_id           text PRIMARY KEY,
  tier             text NOT NULL CHECK (tier IN ('shared', 'dedicated')),
  -- The name of the Worker's Hyperdrive binding for this company's database.
  -- The router also checks it against an allow-list in code: a value here can
  -- never make the Worker read an arbitrary binding.
  database_binding text NOT NULL DEFAULT 'HYPERDRIVE' CHECK (database_binding ~ '^HYPERDRIVE(_[A-Z0-9]+)?$'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- Shared companies use the shared binding; dedicated ones never do.
  CHECK ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);

-- company_settings: append-only. An update INSERTS a new version and the newest
-- row wins, so the connector still needs no UPDATE or DELETE right on any table
-- (test/roles.test.ts), and every change is kept with who made it and when.
CREATE TABLE company_settings (
  org_id            text NOT NULL,
  version           bigint GENERATED ALWAYS AS IDENTITY,
  currency          text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start smallint NOT NULL CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold   numeric(14, 2) NOT NULL CHECK (sales_threshold >= 0),
  changed_by        text NOT NULL,
  changed_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, version)
);

-- The same guard as every other company table (migration 0006).
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector may read its own tenant row (never write it: moving a company
-- between tiers is a planned migration run by the owner), and read and add
-- settings versions.
GRANT SELECT ON tenants TO app_connector;
GRANT SELECT, INSERT ON company_settings TO app_connector;
REVOKE TRUNCATE ON tenants, company_settings FROM PUBLIC, app_connector, CURRENT_USER;

-- The sample company "demo" gets a row in each, so the data matrix has another
-- company's rows to hide in every table. RLS is forced on the owner too, so the
-- owner sets the company for this transaction first.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO tenants (org_id, tier, database_binding) VALUES ('demo', 'shared', 'HYPERDRIVE');
INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold, changed_by)
VALUES ('demo', 'PKR', 7, 250000, 'migration 0007');
