import { describe, expect, it } from "vitest";
import { sqlAs } from "./db";

// The rules that sit OUTSIDE the policies (book lesson 19.10). Row-level security
// can be perfect and still be skipped by a role that bypasses it, emptied by a
// TRUNCATE, or side-stepped through a function or view that runs as its owner.

const superuser = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => sqlAs<T>("superuser", null, text, params);

describe("the connector role", () => {
  it("can't skip row-level security: no BYPASSRLS, not a superuser", async () => {
    const [role] = await superuser<{ rolbypassrls: boolean; rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
      "SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'app_connector'",
    );
    expect(role).toEqual({ rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false });
    // ...and is in no other role it could inherit rights from.
    const memberships = await superuser("SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = 'app_connector'");
    expect(memberships).toEqual([]);
  });

  it("is the role the Worker actually connects as", async () => {
    const [who] = await sqlAs<{ current_user: string }>("connector", null, "SELECT current_user");
    expect(who.current_user).toBe("app_connector");
  });

  it("can't change the schema", async () => {
    await expect(sqlAs("connector", null, "CREATE TABLE public.sneaky (id int)")).rejects.toThrow(/permission denied/);
    await expect(sqlAs("connector", null, "ALTER TABLE products ADD COLUMN sneaky int")).rejects.toThrow(/must be owner/);
    await expect(sqlAs("connector", null, "DROP TABLE products")).rejects.toThrow(/must be owner/);
    await expect(sqlAs("connector", null, "ALTER TABLE products DISABLE ROW LEVEL SECURITY")).rejects.toThrow(/must be owner/);
  });

  it("has no UPDATE, DELETE or TRUNCATE right on any table", async () => {
    const rights = await superuser<{ table: string; privilege: string }>(
      `SELECT table_schema || '.' || table_name AS table, privilege_type AS privilege
         FROM information_schema.role_table_grants
        WHERE grantee = 'app_connector' AND privilege_type IN ('UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')`,
    );
    expect(rights).toEqual([]);
  });
});

describe("gaps outside the policies", () => {
  it("no role may TRUNCATE a table (row-level security doesn't apply to it)", async () => {
    const tables = await superuser<{ name: string; connector: boolean; owner: boolean }>(
      `SELECT c.oid::regclass::text AS name,
              has_table_privilege('app_connector', c.oid, 'TRUNCATE') AS connector,
              has_table_privilege(c.relowner, c.oid, 'TRUNCATE') AS owner
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('public', 'staging') AND c.relkind IN ('r', 'p') AND c.relname <> 'schema_migrations'`,
    );
    expect(tables.length).toBeGreaterThanOrEqual(10);
    expect(tables.filter((t) => t.connector || t.owner)).toEqual([]);
  });

  it("the connector can reach no SECURITY DEFINER function (it would run as its owner)", async () => {
    const definers = await superuser(
      `SELECT p.oid::regprocedure::text AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND has_function_privilege('app_connector', p.oid, 'EXECUTE')`,
    );
    expect(definers).toEqual([]);
  });

  it("the connector can read no view that runs as its owner, and no materialized view", async () => {
    // A plain view reads its tables with its OWNER's rights, and a materialized
    // view is a stored copy with no policies at all. Either would side-step RLS.
    const views = await superuser(
      `SELECT c.oid::regclass::text AS name, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND c.relkind IN ('v', 'm')
          AND has_table_privilege('app_connector', c.oid, 'SELECT')
          AND (c.relkind = 'm' OR NOT coalesce(c.reloptions @> ARRAY['security_invoker=true'], false))`,
    );
    expect(views).toEqual([]);
  });

  it("the migration history is not readable by the connector", async () => {
    await expect(sqlAs("connector", null, "SELECT * FROM schema_migrations")).rejects.toThrow(/permission denied/);
  });
});
