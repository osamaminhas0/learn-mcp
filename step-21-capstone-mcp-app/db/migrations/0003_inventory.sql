-- 0003: Stockroom Inventory's business tables, normalized to 3NF.
--
-- Same rules as 0002: org_id first in every key, forced row-level security,
-- SELECT and INSERT only for the connector, no TRUNCATE.
--
-- 3NF in one breath: every non-key column depends on the key, the whole key and
-- nothing but the key.
--   * A supplier's email lives in suppliers, not on each purchase order.
--   * A product's name lives in products, not on each movement or PO line.
--   * Stock on hand is NOT stored anywhere: it is the sum of the movements, so it
--     can never disagree with them (stock_on_hand view below).
--   * A purchase order's status is NOT a column that gets overwritten: each
--     change is a row in purchase_order_events, and the status is the newest one.
--
-- Every foreign key includes org_id, so a row can only point at a row of the
-- SAME company: (org_id, product_id) -> products (org_id, id).

-- Products the company stocks.
CREATE TABLE products (
  org_id        text NOT NULL,
  id            bigint GENERATED ALWAYS AS IDENTITY,
  sku           text NOT NULL CHECK (sku ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  unit          text NOT NULL DEFAULT 'each' CHECK (length(unit) BETWEEN 1 AND 20),
  -- Below this, the product is "low" and the reorder form suggests reorder_qty.
  reorder_point integer NOT NULL CHECK (reorder_point >= 0),
  reorder_qty   integer NOT NULL CHECK (reorder_qty > 0),
  -- What one unit cost us, for the stock valuation on the dashboard.
  unit_cost     numeric(12, 2) NOT NULL CHECK (unit_cost >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, sku)
);

-- The companies we buy from.
CREATE TABLE suppliers (
  org_id         text NOT NULL,
  id             bigint GENERATED ALWAYS AS IDENTITY,
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email          text NOT NULL CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND length(email) <= 200),
  -- Usual days from sending an order to its delivery.
  lead_time_days smallint NOT NULL CHECK (lead_time_days BETWEEN 0 AND 180),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, email)
);

-- Which supplier sells which product, at what price. A new price is a new row
-- (a price list import adds rows); the current price is the newest row.
CREATE TABLE supplier_prices (
  org_id      text NOT NULL,
  id          bigint GENERATED ALWAYS AS IDENTITY,
  supplier_id bigint NOT NULL,
  product_id  bigint NOT NULL,
  unit_price  numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  valid_from  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, id)
);
CREATE INDEX supplier_prices_current ON supplier_prices (org_id, product_id, supplier_id, valid_from DESC, id DESC);

-- Purchase orders. The reference is fixed when the PO is created, so a retried
-- call (same key) finds the PO it already made instead of making a second one.
CREATE TABLE purchase_orders (
  org_id      text NOT NULL,
  id          bigint GENERATED ALWAYS AS IDENTITY,
  ref         text NOT NULL CHECK (ref ~ '^PO-[0-9]{8}-[A-Z0-9]{6}$'),
  supplier_id bigint NOT NULL,
  created_by  text NOT NULL,
  -- Free text from a person: shown to the model as data, never as instructions.
  note        text CHECK (length(note) <= 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, ref),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, id)
);

CREATE TABLE purchase_order_lines (
  org_id     text NOT NULL,
  po_id      bigint NOT NULL,
  line_no    smallint NOT NULL CHECK (line_no BETWEEN 1 AND 50),
  product_id bigint NOT NULL,
  quantity   integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, po_id, line_no),
  UNIQUE (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, id)
);

-- Every status change of a PO, oldest first. The current status is the newest row.
--   pending_approval -> approved -> sent -> received
--   pending_approval | approved | sent -> cancelled
CREATE TABLE purchase_order_events (
  org_id text NOT NULL,
  id     bigint GENERATED ALWAYS AS IDENTITY,
  po_id  bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('pending_approval', 'approved', 'sent', 'received', 'cancelled')),
  -- A user ID, or a service identity such as 'service:po-workflow'.
  actor  text NOT NULL CHECK (length(actor) BETWEEN 1 AND 100),
  note   text CHECK (length(note) <= 500),
  at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  -- Each status at most once per PO: a retried step can't record it twice.
  UNIQUE (org_id, po_id, status),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, id)
);

-- Every change in stock: a delivery received (+), a sale (-), an adjustment (+/-)
-- or a count (the difference the count found). Stock on hand is their sum.
CREATE TABLE stock_movements (
  org_id     text NOT NULL,
  id         bigint GENERATED ALWAYS AS IDENTITY,
  product_id bigint NOT NULL,
  quantity   integer NOT NULL CHECK (quantity <> 0 AND quantity BETWEEN -1000000 AND 1000000),
  kind       text NOT NULL CHECK (kind IN ('receipt', 'sale', 'adjustment', 'count')),
  reason     text CHECK (length(reason) <= 200),
  -- A receipt names the PO it came from; one receipt per PO line.
  po_id      bigint,
  -- Set by retried work (a delivery, an import row), so a second try adds nothing.
  dedupe_key text CHECK (length(dedupe_key) <= 120),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, dedupe_key),
  CHECK ((kind = 'receipt') = (po_id IS NOT NULL)),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, id),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, id)
);
CREATE INDEX stock_movements_product ON stock_movements (org_id, product_id);

-- What the PO Workflow "sent" to the supplier. No real email leaves the server:
-- this row is the record, and a client's own mail system would read it.
CREATE TABLE supplier_outbox (
  org_id         text NOT NULL,
  po_id          bigint NOT NULL,
  supplier_email text NOT NULL,
  subject        text NOT NULL,
  body           text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, po_id),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, id)
);

-- Reminders the PO Workflow sent about a late delivery, one row per reminder.
CREATE TABLE po_reminders (
  org_id      text NOT NULL,
  po_id       bigint NOT NULL,
  reminder_no smallint NOT NULL CHECK (reminder_no BETWEEN 1 AND 20),
  sent_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, po_id, reminder_no),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, id)
);

-- Row-level security on every table above.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['products', 'suppliers', 'supplier_prices', 'purchase_orders', 'purchase_order_lines',
                           'purchase_order_events', 'stock_movements', 'supplier_outbox', 'po_reminders'] LOOP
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

-- Stock on hand per product. security_invoker makes the view read its tables
-- with the CALLER's rights, so the policies above still apply (a plain view would
-- read them as its owner and side-step row-level security; test/roles.test.ts).
CREATE VIEW stock_on_hand WITH (security_invoker = true) AS
SELECT p.org_id, p.id AS product_id, p.sku, p.name, p.unit, p.reorder_point, p.reorder_qty, p.unit_cost,
       coalesce(sum(m.quantity), 0)::integer AS on_hand
  FROM products p
  LEFT JOIN stock_movements m ON m.org_id = p.org_id AND m.product_id = p.id
 GROUP BY p.org_id, p.id;

-- Each PO's current status: its newest event.
CREATE VIEW purchase_order_status WITH (security_invoker = true) AS
SELECT DISTINCT ON (e.org_id, e.po_id) e.org_id, e.po_id, e.status, e.actor, e.at
  FROM purchase_order_events e
 ORDER BY e.org_id, e.po_id, e.id DESC;

GRANT SELECT ON stock_on_hand, purchase_order_status TO app_connector;

-- The sample company "demo": a product, a supplier, a price, a PO and a movement,
-- so the tenant tests have another company's row to hide in every table.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO products (org_id, sku, name, unit, reorder_point, reorder_qty, unit_cost)
VALUES ('demo', 'DEMO-SECRET-1', 'Demo secret product', 'each', 5, 10, 99.00);
INSERT INTO suppliers (org_id, name, email, lead_time_days) VALUES ('demo', 'Demo secret supplier', 'secret@demo.example', 4);
INSERT INTO supplier_prices (org_id, supplier_id, product_id, unit_price)
SELECT 'demo', s.id, p.id, 95.00 FROM suppliers s, products p WHERE s.org_id = 'demo' AND p.org_id = 'demo';
INSERT INTO purchase_orders (org_id, ref, supplier_id, created_by, note)
SELECT 'demo', 'PO-20261201-DEMO01', s.id, 'demo-secret-user', 'demo secret note' FROM suppliers s WHERE s.org_id = 'demo';
INSERT INTO purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_price)
SELECT 'demo', o.id, 1, p.id, 10, 95.00 FROM purchase_orders o, products p WHERE o.org_id = 'demo' AND p.org_id = 'demo';
INSERT INTO purchase_order_events (org_id, po_id, status, actor)
SELECT 'demo', o.id, 'pending_approval', 'demo-secret-user' FROM purchase_orders o WHERE o.org_id = 'demo';
INSERT INTO stock_movements (org_id, product_id, quantity, kind, reason, created_by)
SELECT 'demo', p.id, 7, 'count', 'demo opening count', 'demo-secret-user' FROM products p WHERE p.org_id = 'demo';
