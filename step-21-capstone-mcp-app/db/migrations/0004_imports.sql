-- 0004: CSV imports through Cloudflare Queues (src/imports.ts).
--
-- Same rules as 0003: org_id first in every key, forced row-level security,
-- SELECT and INSERT only for the connector. An import's progress is never an
-- overwritten counter: each row's outcome is its own row in import_rows, and the
-- import's state is computed from them.

-- One CSV import: a stock count, or one supplier's price list.
CREATE TABLE imports (
  org_id      text NOT NULL,
  import_id   uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('stock_count', 'price_list')),
  -- A price list belongs to one supplier; a stock count to none.
  supplier_id bigint,
  started_by  text NOT NULL CHECK (length(started_by) BETWEEN 1 AND 100),
  total_rows  integer NOT NULL CHECK (total_rows BETWEEN 1 AND 500),
  batches     integer NOT NULL CHECK (batches BETWEEN 1 AND 50),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id),
  CHECK ((kind = 'price_list') = (supplier_id IS NOT NULL)),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, id)
);
CREATE INDEX imports_recent ON imports (org_id, created_at DESC);

-- Each row's outcome. The primary key makes a redelivered batch record a row once.
CREATE TABLE import_rows (
  org_id     text NOT NULL,
  import_id  uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number BETWEEN 1 AND 500),
  status     text NOT NULL CHECK (status IN ('done', 'failed', 'refused')),
  -- Why a row failed or was refused, or what a done row changed.
  reason     text CHECK (length(reason) <= 300),
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['imports', 'import_rows'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I FOR ALL TO PUBLIC
                      USING (org_id = current_setting('app.tenant_id', true))
                      WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$, t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO app_connector', t);
    EXECUTE format('REVOKE TRUNCATE ON %I FROM PUBLIC, app_connector, CURRENT_USER', t);
  END LOOP;
END
$$;

-- The sample company "demo" gets an import too, so the tenant tests have another
-- company's row to hide in these tables.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO imports (org_id, import_id, kind, started_by, total_rows, batches)
VALUES ('demo', '00000000-0000-4000-8000-00000000d3e0', 'stock_count', 'demo-secret-user', 1, 1);
INSERT INTO import_rows (org_id, import_id, row_number, status, reason)
VALUES ('demo', '00000000-0000-4000-8000-00000000d3e0', 1, 'failed', 'demo secret reason');
