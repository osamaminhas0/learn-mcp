-- 0015: billing (step 20). Which plan each company is on, and how it got there.
--
-- Billing is control-plane data, like the tenants table (0007): the server reads
-- it for EVERY company from the SHARED database, whatever the company's tier, so
-- a Stripe webhook (which doesn't know the tier) always has one place to look.
-- The tables exist, empty, in every dedicated database too, because migrations
-- are the same everywhere.
--
-- Append-only like every table since 0010: the connector may SELECT and INSERT,
-- never UPDATE or DELETE. A plan change is a NEW row; the newest by Stripe's
-- event time wins. So the history of every upgrade and cancellation is kept.

-- billing_checkouts: one row per Stripe Checkout session the SERVER created, for
-- the signed-in company, by an admin. This row, not anything inside the Stripe
-- event, is how a webhook finds the company a payment belongs to.
CREATE TABLE billing_checkouts (
  session_id   text PRIMARY KEY CHECK (session_id ~ '^cs_(test|live)_[A-Za-z0-9]{10,200}$'),
  org_id       text NOT NULL,
  plan         text NOT NULL CHECK (plan IN ('pro', 'team')),
  requested_by text NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 100),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_checkouts_org ON billing_checkouts (org_id, created_at DESC);

-- billing_plan_changes: every plan a company has been put on, by which Stripe
-- event. No row means the Free plan.
CREATE TABLE billing_plan_changes (
  id                  bigint GENERATED ALWAYS AS IDENTITY,
  org_id              text NOT NULL,
  plan                text NOT NULL CHECK (plan IN ('free', 'pro', 'team')),
  -- Stripe's subscription status when it changed (active, past_due, canceled, ...).
  status              text NOT NULL CHECK (status ~ '^[a-z_]{1,40}$'),
  stripe_subscription text CHECK (stripe_subscription ~ '^sub_[A-Za-z0-9]{6,200}$'),
  stripe_customer     text CHECK (stripe_customer ~ '^cus_[A-Za-z0-9]{6,200}$'),
  stripe_event_id     text NOT NULL CHECK (stripe_event_id ~ '^evt_[A-Za-z0-9]{6,200}$'),
  -- Stripe's own time for the event: what decides "newer", not when it arrived.
  event_created       timestamptz NOT NULL,
  changed_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);
CREATE INDEX billing_plan_changes_latest ON billing_plan_changes (org_id, event_created DESC, id DESC);
CREATE INDEX billing_plan_changes_subscription ON billing_plan_changes (stripe_subscription);

-- billing_events: every Stripe event we acted on, once. The primary key is the
-- idempotency guard: the same event delivered twice inserts once, so it changes
-- the plan once, even when two deliveries race.
CREATE TABLE billing_events (
  event_id      text PRIMARY KEY CHECK (event_id ~ '^evt_[A-Za-z0-9]{6,200}$'),
  org_id        text NOT NULL,
  type          text NOT NULL CHECK (type ~ '^[a-z_.]{1,80}$'),
  event_created timestamptz NOT NULL,
  -- applied: the plan changed; stale: older than a change already applied, so ignored;
  -- ignored: nothing to do (an unpaid session, an unknown price).
  outcome       text NOT NULL CHECK (outcome IN ('applied', 'stale', 'ignored')),
  processed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_events_org ON billing_events (org_id, processed_at DESC);

-- The same guard as every other company table (migration 0006).
ALTER TABLE billing_checkouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_checkouts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON billing_checkouts FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE billing_plan_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_plan_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON billing_plan_changes FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE billing_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON billing_events FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The webhook arrives with no signed-in user, so no company is set and forced
-- row-level security hides every row. ONE narrow way in: a second, SELECT-only
-- policy that shows the row whose Stripe ID equals app.stripe_ref, which only
-- src/db.ts sets, from a signature-verified event. It reveals that one row (so
-- its org_id), nothing else; it never allows an INSERT, because WITH CHECK comes
-- only from tenant_isolation. The plan is then changed inside forTenant, as that
-- company. A wrong or forged ID matches no row.
CREATE POLICY stripe_lookup ON billing_checkouts FOR SELECT TO PUBLIC
  USING (session_id = current_setting('app.stripe_ref', true));
CREATE POLICY stripe_lookup ON billing_plan_changes FOR SELECT TO PUBLIC
  USING (stripe_subscription = current_setting('app.stripe_ref', true));

GRANT SELECT, INSERT ON billing_checkouts, billing_plan_changes, billing_events TO app_connector;
REVOKE TRUNCATE ON billing_checkouts, billing_plan_changes, billing_events FROM PUBLIC, app_connector, CURRENT_USER;

-- The audit log learns one more outcome: a call refused because the company's
-- plan has no units left this month.
ALTER TABLE audit_log DROP CONSTRAINT audit_log_outcome_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_outcome_check
  CHECK (outcome IN ('ok', 'error', 'forbidden', 'rate_limited', 'threw', 'confirmation_asked', 'over_limit'));

-- The sample company "demo" gets a row in each, so the data matrix has another
-- company's billing rows to hide (and to try to change).
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO billing_checkouts (session_id, org_id, plan, requested_by)
VALUES ('cs_test_demoSecretSession0001', 'demo', 'team', 'demo-secret-user');
INSERT INTO billing_plan_changes (org_id, plan, status, stripe_subscription, stripe_customer, stripe_event_id, event_created)
VALUES ('demo', 'team', 'active', 'sub_demoSecretSub0001', 'cus_demoSecretCus0001', 'evt_demoSecretEvent0001', now());
INSERT INTO billing_events (event_id, org_id, type, event_created, outcome)
VALUES ('evt_demoSecretEvent0001', 'demo', 'checkout.session.completed', now(), 'applied');
