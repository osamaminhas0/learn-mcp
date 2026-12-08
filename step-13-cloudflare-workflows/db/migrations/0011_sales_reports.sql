-- 0011: yearly sales reports, built by a Cloudflare Workflow (step 13).
--
-- Like every table the connector writes, these are append-only: the connector
-- gets SELECT and INSERT, never UPDATE or DELETE (test/roles.test.ts). A report's
-- state is READ from which rows exist, never kept in a column that would need
-- UPDATE. That also makes every Workflow step safe to retry: each write is keyed,
-- and a second run of the same step finds its row already there.
--
--   sales_reports      one row when start_sales_report is called (who, which year)
--   report_progress    one row per finished Workflow step ("month 2026-03 read")
--   report_results     the finished report, written once by the "save" step
--   report_decisions   the end of the run: published, refused or expired

CREATE TABLE sales_reports (
  org_id      text NOT NULL,
  report_id   uuid NOT NULL,               -- also the Workflow instance ID
  started_by  text NOT NULL,               -- the user whose rights are re-checked before publishing
  year        integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id)
);

CREATE TABLE report_progress (
  org_id      text NOT NULL,
  report_id   uuid NOT NULL,
  step        text NOT NULL CHECK (char_length(step) BETWEEN 1 AND 64),
  position    integer NOT NULL CHECK (position BETWEEN 1 AND 100),  -- order of the steps, for "step 5 of 15"
  done_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id, step),
  FOREIGN KEY (org_id, report_id) REFERENCES sales_reports (org_id, report_id)
);

CREATE TABLE report_results (
  org_id      text NOT NULL,
  report_id   uuid NOT NULL,
  summary     jsonb NOT NULL CHECK (pg_column_size(summary) < 100000),
  saved_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id),
  FOREIGN KEY (org_id, report_id) REFERENCES sales_reports (org_id, report_id)
);

CREATE TABLE report_decisions (
  org_id      text NOT NULL,
  report_id   uuid NOT NULL,
  decision    text NOT NULL CHECK (decision IN ('published', 'refused', 'expired')),
  decided_by  text,                        -- the approving admin, for published and refused
  reason      text CHECK (char_length(reason) <= 300),
  decided_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id),         -- one decision per report, ever
  FOREIGN KEY (org_id, report_id) REFERENCES report_results (org_id, report_id),
  CHECK ((decision = 'published') = (reason IS NULL))
);

ALTER TABLE sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_reports FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE report_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_progress FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_progress FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE report_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_results FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_results FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE report_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_decisions FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON sales_reports, report_progress, report_results, report_decisions TO app_connector;
REVOKE TRUNCATE ON sales_reports, report_progress, report_results, report_decisions FROM PUBLIC, app_connector, CURRENT_USER;

-- The sample company "demo" gets one published report, so the data matrix has
-- another company's rows to hide in all four tables.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO sales_reports (org_id, report_id, started_by, year)
VALUES ('demo', '00000000-0000-4000-8000-00000000d4e0', 'migration 0011', 2026);
INSERT INTO report_progress (org_id, report_id, step, position)
VALUES ('demo', '00000000-0000-4000-8000-00000000d4e0', 'save report', 13);
INSERT INTO report_results (org_id, report_id, summary)
VALUES ('demo', '00000000-0000-4000-8000-00000000d4e0',
        '{"year": 2026, "demo": true, "note": "Demo company report: Demo Secret Customer bought Demo Secret Product"}');
INSERT INTO report_decisions (org_id, report_id, decision, decided_by)
VALUES ('demo', '00000000-0000-4000-8000-00000000d4e0', 'published', 'migration 0011');
