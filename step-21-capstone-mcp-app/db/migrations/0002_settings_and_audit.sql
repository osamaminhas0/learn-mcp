-- 0002: each company's settings, and the audit log.
--
-- Every company table in this database follows the same rules (book chapter 19):
--   * it carries org_id, and its primary key starts with it;
--   * row-level security is ENABLED and FORCED (so the owner obeys it too), with
--     USING and WITH CHECK on current_setting('app.tenant_id', true), which
--     forTenant() sets per transaction. No company set means NULL, and
--     org_id = NULL is never true, so a query with no company sees nothing;
--   * the connector gets SELECT and INSERT only. Nothing is ever updated or
--     deleted: a change is a new row (settings versions, stock movements,
--     purchase-order events), so history is kept and a bug can't rewrite it;
--   * nobody may TRUNCATE (row-level security doesn't apply to it).

-- company_settings: append-only. An update INSERTS a new version and the newest
-- row wins, and every change is kept with who made it and when.
CREATE TABLE company_settings (
  org_id              text NOT NULL,
  version             bigint GENERATED ALWAYS AS IDENTITY,
  currency            text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- The purchase-order Workflow reminds the manager when a delivery is this many
  -- days late, and again every this many days until it arrives or is cancelled.
  reminder_after_days smallint NOT NULL CHECK (reminder_after_days BETWEEN 1 AND 60),
  changed_by          text NOT NULL,
  changed_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, version)
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT ON company_settings TO app_connector;

-- audit_log (step 16): one row per tool call: who called which tool, when, and
-- how it ended. It records NO arguments and NO results: those can hold supplier
-- names, emails and prices, and never a token or a secret. The request ID joins
-- it to the Workers Logs line of the same call.
CREATE TABLE audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      text NOT NULL,
  -- The user's ID (from the verified token), or a service identity such as
  -- 'service:po-workflow' for work with no person behind it.
  actor       text NOT NULL CHECK (length(actor) BETWEEN 1 AND 100),
  tool        text NOT NULL CHECK (tool ~ '^[a-z][a-z0-9_]{0,63}$'),
  outcome     text NOT NULL CHECK (outcome IN ('ok', 'error', 'forbidden', 'rate_limited', 'threw', 'confirmation_asked')),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  request_id  text NOT NULL CHECK (length(request_id) BETWEEN 1 AND 100),
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_org_at ON audit_log (org_id, at DESC, id DESC);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT ON audit_log TO app_connector;

REVOKE TRUNCATE ON company_settings, audit_log FROM PUBLIC, app_connector, CURRENT_USER;

-- The sample company "demo" gets a row in each, so the tenant tests always have
-- another company's rows to hide. RLS is forced on the owner too, so the owner
-- sets the company for this transaction first.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO company_settings (org_id, currency, reminder_after_days, changed_by) VALUES ('demo', 'PKR', 3, 'migration 0002');
INSERT INTO audit_log (org_id, actor, tool, outcome, duration_ms, request_id)
VALUES ('demo', 'demo-secret-user', 'remove_member', 'ok', 12, 'demo-secret-request');
