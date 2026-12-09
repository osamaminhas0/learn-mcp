-- 0013: business events (step 15), with the transactional outbox pattern.
--
-- An event is written to event_outbox IN THE SAME TRANSACTION as the change that
-- caused it (createOrder in src/orders.ts). So:
--   * a rolled-back order never leaves an event behind (they commit or roll back together);
--   * a committed order always has its event, even if the Worker stops before it
--     sends anything: the cron relay finds outbox rows with no publication row and
--     publishes them (src/events.ts, relayOutbox).
--
-- Like every table since 0010, it is append-only for the connector: SELECT and
-- INSERT, never UPDATE or DELETE. "Has this event been published?" is READ from
-- whether an event_publications row exists, never from a flag that is updated.
--
--   event_outbox         one row per event: its stable ID, name and small payload
--   event_publications   one row once an event has been fanned out to every
--                        subscriber (or given up on); the relay skips those

CREATE TABLE event_outbox (
  -- The poll cursor: a number that only grows, so "everything after cursor N" is
  -- one index range. Shared by all companies in this database, which is fine:
  -- RLS and the org_id filter decide which rows a company sees, never the number.
  seq          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id       text NOT NULL,
  -- Stable and deterministic (evt_order_<order_ref>, evt_threshold_<YYYY-MM>), so
  -- writing the same event twice is refused by the UNIQUE below, and a client
  -- that receives it twice can drop the copy.
  event_id     text NOT NULL CHECK (event_id ~ '^evt_[A-Za-z0-9_-]{1,80}$'),
  name         text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  -- Small and free of personal data: IDs, totals, a customer's business name.
  -- Never an email, phone or address (see src/events.ts for each payload).
  data         jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object' AND octet_length(data::text) <= 2000),
  -- The user whose action caused it (an order's creator). Not sent to clients.
  caused_by    text NOT NULL,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, event_id)
);
CREATE INDEX event_outbox_org_seq ON event_outbox (org_id, seq);

CREATE TABLE event_publications (
  org_id        text NOT NULL,
  event_id      text NOT NULL,
  delivered_to  integer NOT NULL CHECK (delivered_to >= 0),  -- webhooks that accepted it
  -- 'publisher' when a tool's own queue message got it there, 'relay' when the
  -- cron relay had to (the Worker stopped between commit and send).
  published_by  text NOT NULL CHECK (published_by IN ('publisher', 'relay')),
  published_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id),   -- the first publication is the one kept
  FOREIGN KEY (org_id, event_id) REFERENCES event_outbox (org_id, event_id)
);

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_outbox FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE event_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_publications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_publications FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON event_outbox, event_publications TO app_connector;
REVOKE TRUNCATE ON event_outbox, event_publications FROM PUBLIC, app_connector, CURRENT_USER;

-- The sample company "demo" gets one event of each kind, so the data matrix has
-- another company's rows to hide in both tables.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO event_outbox (org_id, event_id, name, data, caused_by)
VALUES
  ('demo', 'evt_order_DEMO-SECRET-1', 'order.created',
   '{"order_ref": "DEMO-SECRET-1", "order_date": "2026-03-01", "customer_name": "Demo Secret Customer", "total": 123456, "currency": "PKR"}', 'migration 0013'),
  ('demo', 'evt_threshold_2026-03', 'sales.threshold_reached',
   '{"month": "2026-03", "total": 950000, "threshold": 900000, "currency": "PKR"}', 'migration 0013');
INSERT INTO event_publications (org_id, event_id, delivered_to, published_by)
VALUES ('demo', 'evt_order_DEMO-SECRET-1', 0, 'relay'), ('demo', 'evt_threshold_2026-03', 0, 'relay');
