-- 0012: sales reports as MCP tasks (step 14).
--
-- Step 13's reports always covered one calendar year. A task-based report
-- (generate_sales_report) covers any run of 1 to 24 whole months, and one that
-- covers MORE than a year pauses in input_required until the user who started it
-- confirms the size. Like 0011, everything stays append-only: the connector gets
-- SELECT and INSERT, never UPDATE or DELETE, and a report's state is READ from
-- which rows exist.
--
--   sales_reports.first_month / month_count   the period; NULL means "the calendar
--                                             year in `year`" (every step 13 row)
--   report_confirmations                      the starter's answer to "this report
--                                             covers N months: run it?"
--   report_cancellations                      how a task ended early: declined,
--                                             cancelled, no answer in time, or the
--                                             starter left the company

-- Nullable, so the rows step 13 wrote stay valid without an UPDATE (an UPDATE
-- here would also need app.tenant_id for every company, because RLS is forced).
ALTER TABLE sales_reports
  ADD COLUMN first_month date CHECK (first_month = date_trunc('month', first_month)::date),
  ADD COLUMN month_count integer CHECK (month_count BETWEEN 1 AND 24),
  ADD CONSTRAINT period_both_or_neither CHECK ((first_month IS NULL) = (month_count IS NULL));

CREATE TABLE report_confirmations (
  org_id       text NOT NULL,
  report_id    uuid NOT NULL,
  answer       text NOT NULL CHECK (answer IN ('confirmed', 'declined')),
  answered_by  text NOT NULL,               -- re-checked by the Workflow: must be the starter
  answered_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id),          -- one answer per report: a second tasks/update changes nothing
  FOREIGN KEY (org_id, report_id) REFERENCES sales_reports (org_id, report_id)
);

CREATE TABLE report_cancellations (
  org_id        text NOT NULL,
  report_id     uuid NOT NULL,
  reason        text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
  cancelled_by  text,                       -- the user who cancelled; NULL when the server did (timeout, removal)
  cancelled_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id),          -- the first way a task ended is the one kept
  FOREIGN KEY (org_id, report_id) REFERENCES sales_reports (org_id, report_id)
);

ALTER TABLE report_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_confirmations FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE report_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_cancellations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_cancellations FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON report_confirmations, report_cancellations TO app_connector;
REVOKE TRUNCATE ON report_confirmations, report_cancellations FROM PUBLIC, app_connector, CURRENT_USER;

-- The sample company "demo" gets an 18-month report that was confirmed and then
-- cancelled, so the data matrix has another company's rows in both new tables.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO sales_reports (org_id, report_id, started_by, year, first_month, month_count)
VALUES ('demo', '00000000-0000-4000-8000-00000000d4e1', 'migration 0012', 2025, '2025-07-01', 18);
INSERT INTO report_confirmations (org_id, report_id, answer, answered_by)
VALUES ('demo', '00000000-0000-4000-8000-00000000d4e1', 'confirmed', 'migration 0012');
INSERT INTO report_cancellations (org_id, report_id, reason, cancelled_by)
VALUES ('demo', '00000000-0000-4000-8000-00000000d4e1', 'Demo company task cancelled: Demo Secret Customer', 'migration 0012');
