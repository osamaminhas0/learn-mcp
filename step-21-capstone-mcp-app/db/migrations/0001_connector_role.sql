-- 0001: the connector role, the ONLY role the Worker connects as.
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

-- Reach the schema, but create nothing in it (USAGE, never CREATE).
GRANT USAGE ON SCHEMA public TO app_connector;
