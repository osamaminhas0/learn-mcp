// npm run check:live-rls [-- --production | --staging]
//
// Reads the REAL Neon branch (dev by default) and checks the two things tenant
// isolation rests on, which the test suite can only check on its local copy:
//   1. the role the Worker connects as (app_connector) can't skip row-level security:
//      no BYPASSRLS, no superuser, can't create roles or databases;
//   2. every table with an org_id column has row-level security switched on AND
//      forced (so even the table's owner obeys it), with a policy on
//      app.tenant_id for both reading (USING) and writing (WITH CHECK).
// Read-only: catalog queries only, nothing is changed. Connects as the owner (the
// git-ignored .env), and never prints the connection string. Exits 1 on any failure.
import pg from "pg";
import { databaseUrl, TARGET_NAME } from "./migrations.ts";

interface TableRow {
  table: string;
  rls: boolean;
  forced: boolean;
  using_tenant: boolean;
  check_tenant: boolean;
}

const client = new pg.Client({ connectionString: databaseUrl() });
client.on("error", (error) => console.error("database connection error:", error.message));
await client.connect();
const failures: string[] = [];
try {
  const { rows: roles } = await client.query<{ rolbypassrls: boolean; rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
    "SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'app_connector'",
  );
  const role = roles[0];
  if (!role) failures.push("there is no app_connector role on this branch");
  else {
    for (const [flag, on] of Object.entries(role)) if (on) failures.push(`app_connector has ${flag}`);
    console.log(`app_connector: BYPASSRLS ${role.rolbypassrls}, superuser ${role.rolsuper}, create role ${role.rolcreaterole}, create database ${role.rolcreatedb}`);
  }

  // Every public table that holds a company's rows, with its RLS switches and whether
  // some policy ties both reads and writes to app.tenant_id.
  const { rows: tables } = await client.query<TableRow>(`
    SELECT c.relname AS table,
           c.relrowsecurity AS rls,
           c.relforcerowsecurity AS forced,
           COALESCE(bool_or(p.qual LIKE '%app.tenant_id%'), false) AS using_tenant,
           COALESCE(bool_or(p.with_check LIKE '%app.tenant_id%' OR (p.with_check IS NULL AND p.cmd IN ('ALL', 'UPDATE') AND p.qual LIKE '%app.tenant_id%')), false) AS check_tenant
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN information_schema.columns col ON col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'org_id'
      LEFT JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = c.relname
     WHERE c.relkind IN ('r', 'p')
     GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
     ORDER BY c.relname`);
  if (!tables.length) failures.push("no table with an org_id column was found (wrong branch?)");
  console.log(`\n${tables.length} company tables on the ${TARGET_NAME} branch:`);
  console.log("| Table | RLS on | Forced | Reads filtered by tenant | Writes checked against tenant |");
  console.log("| --- | --- | --- | --- | --- |");
  for (const t of tables) {
    const mark = (ok: boolean) => (ok ? "yes" : "**NO**");
    console.log(`| ${t.table} | ${mark(t.rls)} | ${mark(t.forced)} | ${mark(t.using_tenant)} | ${mark(t.check_tenant)} |`);
    if (!t.rls) failures.push(`${t.table}: row-level security is off`);
    if (!t.forced) failures.push(`${t.table}: row-level security is not forced`);
    if (!t.using_tenant) failures.push(`${t.table}: no policy filters reads by app.tenant_id`);
    if (!t.check_tenant) failures.push(`${t.table}: no policy checks writes against app.tenant_id`);
  }
} finally {
  await client.end();
}
if (failures.length) {
  console.error(`\nFAILED (${failures.length}):\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("\nPASSED: the connector role can't skip row-level security, and every company table forces it on app.tenant_id.");
