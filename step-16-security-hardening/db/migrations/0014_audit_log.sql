-- 0014: the audit log (step 16). One row per tool call: who called which tool,
-- when, and how it ended. It answers "who did what?" for a company admin, and a
-- security review later.
--
-- It records NO arguments and NO results: those can hold customer names, emails
-- and amounts, and never a token or a secret. The tool name and the outcome say
-- what happened; the request ID joins it to the Workers Logs line of the same call.
--
-- Append-only like every table since 0010: the connector may SELECT and INSERT,
-- never UPDATE or DELETE, so a compromised Worker (or a bug) can add rows but not
-- rewrite history. Row-level security keeps each company to its own rows.

CREATE TABLE audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      text NOT NULL,
  -- The user's ID (from the verified token), or a service identity such as
  -- 'service:event-relay' for work with no person behind it.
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
REVOKE TRUNCATE ON audit_log FROM PUBLIC, app_connector, CURRENT_USER;

-- The sample company "demo" gets one row, so the data matrix has another
-- company's audit entry to hide.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO audit_log (org_id, actor, tool, outcome, duration_ms, request_id)
VALUES ('demo', 'demo-secret-user', 'remove_member', 'ok', 12, 'demo-secret-request');
