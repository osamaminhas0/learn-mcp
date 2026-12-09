-- 0006: row-level security on every table that holds a company's rows.
--
-- The tools already filter on org_id. These policies are the second guard: if a
-- query ever forgets its filter, Postgres itself still shows only the current
-- company's rows (book lessons 19.8 and 19.9).
--
-- * ENABLE turns the policies on. FORCE applies them to the table's owner too,
--   so no role we connect as skips them by accident. (A role with BYPASSRLS or a
--   superuser still skips them, which is why app_connector has neither.)
-- * USING decides which rows a query may see, update or delete. WITH CHECK
--   decides which rows it may write. Both read the company from app.tenant_id,
--   which forTenant() sets per transaction with set_config(..., true).
-- * current_setting('app.tenant_id', true) returns NULL when no company is set,
--   and org_id = NULL is never true, so a query with no company sees nothing
--   and can write nothing: the policy fails closed.
-- * TO PUBLIC (every role), not only app_connector: a policy for one role would
--   leave every other role with no policy, and FORCE then shows it nothing.

-- The 3NF business tables.
ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON categories FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON products FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customers FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON orders FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_items FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The staging tables from step 5 hold company rows too.
ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.flat_sales FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.sales_1nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.sales_1nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.sales_1nf FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.orders_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.orders_2nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.orders_2nf FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.products_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.products_2nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.products_2nf FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.order_items_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.order_items_2nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.order_items_2nf FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Row-level security doesn't apply to TRUNCATE: it empties a table for every
-- company at once. No tool needs it, so neither role may do it. (An owner holds
-- every right on its tables until it revokes them from itself.)
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM PUBLIC, app_connector, CURRENT_USER;

-- Speed: every policy compares org_id, and every primary key already starts with
-- org_id, so the existing indexes serve the policies. Nothing to add.
