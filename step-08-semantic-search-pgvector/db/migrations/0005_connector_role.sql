-- 0005: the connector role, the ONLY role the Worker connects as.
--
-- Two roles, two jobs:
--   * the owner role (neondb_owner on Neon) owns the tables and runs migrations
--     and seed scripts, from your machine only;
--   * app_connector reads and writes business rows for the MCP tools, and can't
--     change the schema.
--
-- Why a SQL migration and not the Neon console: a role made in the console or the
-- API joins neon_superuser and gets BYPASSRLS, which skips every row-level
-- security policy. A role made with CREATE ROLE gets only what we grant here.
--
-- No password here: this file is committed. `npm run db:connector-password` sets
-- one per branch and writes the connection string to the git-ignored .env.
-- Roles belong to the whole Postgres server (the Neon branch), so create it only
-- if it isn't there yet.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_connector') THEN
    CREATE ROLE app_connector WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
END
$$;

-- (No ALTER ROLE ... NOBYPASSRLS here: only a role that itself has BYPASSRLS may
-- change that attribute. test/roles.test.ts fails if the role ever has it.)

-- Reach the two schemas, but create nothing in them (USAGE, never CREATE).
GRANT USAGE ON SCHEMA public, staging TO app_connector;

-- Read every business table.
GRANT SELECT ON categories, products, customers, orders, order_items TO app_connector;
-- compare_designs reads the original sheet; the 1NF and 2NF tables were steps on
-- the way to 3NF and no tool needs them, so the connector can't read them.
GRANT SELECT ON staging.flat_sales TO app_connector;

-- Write only what create_order writes: an order and its lines. No UPDATE, no DELETE.
GRANT INSERT ON orders, order_items TO app_connector;
