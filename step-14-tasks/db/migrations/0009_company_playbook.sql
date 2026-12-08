-- 0009: each company's sales playbook (step 10), the data behind its
-- company-playbook skill.
--
-- Append-only, like company_settings: an admin's update INSERTS a new version
-- and the newest row wins, so the connector still needs no UPDATE or DELETE
-- right on any table, and every change is kept with who made it and when.
--
-- These are PLAIN DATA written by a company admin. The server quotes them inside
-- a fixed skill template (src/skills.ts); they are never written into the skill
-- as instructions, and they never decide what a tool is allowed to do.
CREATE TABLE company_playbook (
  org_id               text NOT NULL,
  version              bigint GENERATED ALWAYS AS IDENTITY,
  -- The company's monthly revenue target, in the company's own currency.
  monthly_sales_target numeric(14, 2) NOT NULL CHECK (monthly_sales_target >= 0),
  -- Short notes on product terms, e.g. "Cooking oil sells only in cartons of 12".
  product_terms        text[] NOT NULL DEFAULT '{}' CHECK (cardinality(product_terms) <= 10),
  -- Who signs off what, e.g. "Orders over 500,000 need the sales manager's OK".
  sign_off_steps       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(sign_off_steps) <= 10),
  changed_by           text NOT NULL,
  changed_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, version)
);

-- The same guard as every other company table (migration 0006).
ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_playbook FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON company_playbook TO app_connector;
REVOKE TRUNCATE ON company_playbook FROM PUBLIC, app_connector, CURRENT_USER;

-- The sample company "demo" gets a playbook, so the data matrix has another
-- company's rows to hide in this table too.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO company_playbook (org_id, monthly_sales_target, product_terms, sign_off_steps, changed_by)
VALUES ('demo', 900000, ARRAY['Demo terms: cartons only'], ARRAY['Demo sign-off: the demo manager approves'], 'migration 0009');
