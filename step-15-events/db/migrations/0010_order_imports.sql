-- 0010: background bulk order imports (step 12).
--
-- Both tables are append-only, like every table the connector writes: the
-- connector gets SELECT and INSERT, never UPDATE or DELETE (test/roles.test.ts).
-- An import's progress is COUNTED from import_rows instead of kept in a counter
-- that would need UPDATE, so a retried queue message can never count twice.

-- imports: one row per bulk_import_orders call, written by the producer.
CREATE TABLE imports (
  org_id      text NOT NULL,
  import_id   uuid NOT NULL,
  started_by  text NOT NULL,          -- the user whose rights the consumer re-checks
  total_rows  integer NOT NULL CHECK (total_rows BETWEEN 1 AND 500),
  batches     integer NOT NULL CHECK (batches BETWEEN 1 AND 10),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

-- import_rows: one row per CSV row once it is finished, done or failed. The
-- primary key (company, import, row number) is what makes the consumer
-- idempotent: a retried message that reaches a row already recorded is refused
-- by the key, and the order it was about to create rolls back with it.
CREATE TABLE import_rows (
  org_id     text NOT NULL,
  import_id  uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number >= 1),
  status     text NOT NULL CHECK (status IN ('done', 'failed', 'refused')),
  order_ref  text,                     -- the order created, for a done row
  reason     text CHECK (char_length(reason) <= 300),  -- why, for a failed or refused row
  finished_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id),
  CHECK ((status = 'done') = (order_ref IS NOT NULL))
);

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_rows FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON imports, import_rows TO app_connector;
REVOKE TRUNCATE ON imports, import_rows FROM PUBLIC, app_connector, CURRENT_USER;

-- The sample company "demo" gets one finished import, so the data matrix has
-- another company's rows to hide in both tables.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO imports (org_id, import_id, started_by, total_rows, batches)
VALUES ('demo', '00000000-0000-4000-8000-00000000d3e0', 'migration 0010', 1, 1);
INSERT INTO import_rows (org_id, import_id, row_number, status, reason)
VALUES ('demo', '00000000-0000-4000-8000-00000000d3e0', 1, 'failed', 'Demo import: row failed on purpose');
