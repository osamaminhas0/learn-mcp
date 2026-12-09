// The migration runner, used by `npm run db:migrate` and by the tests' setup.
// It applies the numbered SQL files in db/migrations/ in order, each one once,
// each inside its own transaction, and records what ran in schema_migrations.
// It runs in Node on your machine, never in the Worker: the Worker only reads.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Client } from "pg";

// Paths as strings: the Workers and Node type definitions disagree about URL.
export const MIGRATIONS_DIR = fileURLToPath(new URL("../db/migrations/", import.meta.url).href);
const ENV_FILE = fileURLToPath(new URL("../.env", import.meta.url).href);

export async function applyMigrations(client: Client, log: (line: string) => void = console.log): Promise<string[]> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename   text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  const { rows } = await client.query<{ filename: string; checksum: string }>(
    "SELECT filename, checksum FROM public.schema_migrations",
  );
  const done = new Map(rows.map((r) => [r.filename, r.checksum]));

  const dir = MIGRATIONS_DIR;
  const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  const applied: string[] = [];

  for (const file of files) {
    const sql = readFileSync(join(dir, file), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const previous = done.get(file);
    if (previous) {
      // An applied migration must never change: other databases already ran the old one.
      if (previous !== checksum) {
        throw new Error(`${file} was changed after it was applied. Add a new numbered migration instead of editing it.`);
      }
      continue;
    }
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO public.schema_migrations (filename, checksum) VALUES ($1, $2)", [file, checksum]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`${file} failed and was rolled back: ${(error as Error).message}`);
    }
    log(`applied ${file}`);
    applied.push(file);
  }
  return applied;
}

// The owner's connection strings live in the git-ignored .env, NOT in .dev.vars:
// wrangler dev hands everything in .dev.vars to the Worker, and the Worker must
// never hold the owner's password. It reaches Neon only through Hyperdrive.
//   DATABASE_URL             the owner role on the dev branch (step-12-dev), the default
//   DATABASE_URL_PRODUCTION  the owner role on the production branch (step-12)

//   DATABASE_URL_STAGING     step 18: the owner role on the staging branch (step-18-staging)

/**
 * Step 18 has two deployed environments, each with its own D1, KV and Neon branches:
 * production (the top level of wrangler.jsonc) and staging (env.staging). A script
 * aims at staging with --staging, at production with --production, and at the
 * local `npm run dev` otherwise (--local for D1 and KV).
 */
export const STAGING = process.argv.includes("--staging");
export const TARGET_NAME = STAGING ? "staging" : process.argv.includes("--production") ? "production" : "dev";

/** The `wrangler d1 execute <db> ...` arguments for the sign-in database of the chosen environment. */
export function d1Target(local: boolean): string[] {
  if (STAGING) return ["learn-mcp-step-18-staging-auth", "--remote", "--env", "staging"];
  return ["learn-mcp-step-18-auth", local ? "--local" : "--remote"];
}

/** The `wrangler kv ...` location arguments (binding TENANT_KV) of the chosen environment. */
export function kvTarget(local: boolean): string[] {
  return STAGING ? ["--remote", "--env", "staging"] : [local ? "--local" : "--remote"];
}

/** Reads one KEY=value line from this step's .env. */
export function readEnvFile(key: string): string | undefined {
  try {
    const line = readFileSync(ENV_FILE, "utf8").split(/\r?\n/).find((l) => l.startsWith(`${key}=`));
    return line?.slice(key.length + 1).trim() || undefined;
  } catch {
    return undefined; // no .env yet
  }
}

/** Sets one KEY=value line in .env, keeping every other line. Never prints the value. */
export function writeEnvFile(key: string, value: string): void {
  let lines: string[] = [];
  try {
    lines = readFileSync(ENV_FILE, "utf8").split(/\r?\n/).filter((l) => l && !l.startsWith(`${key}=`));
  } catch {
    // no .env yet: start one
  }
  writeFileSync(ENV_FILE, [...lines, `${key}=${value}`].join("\n") + "\n");
}

/**
 * Every tenant database this server routes to: the shared one, and one entry
 * per dedicated company database. Each has the same migrations. `binding` is the
 * Worker's Hyperdrive binding for it (the allow-list in src/db.ts must match).
 */
export const TENANT_DATABASES = [
  { name: "shared", flag: "", envPrefix: "", binding: "HYPERDRIVE" },
  { name: "enterprise", flag: "--enterprise", envPrefix: "ENTERPRISE_", binding: "HYPERDRIVE_ENTERPRISE" },
] as const;
export type TenantDatabase = (typeof TENANT_DATABASES)[number];

/** The tenant database named on the command line: --enterprise, or the shared one by default. */
export function selectedDatabase(argv: string[] = process.argv): TenantDatabase {
  return TENANT_DATABASES.find((d) => d.flag && argv.includes(d.flag)) ?? TENANT_DATABASES[0];
}

/**
 * The owner's connection string for one tenant database's branch: the dev branch
 * by default, or production when the command line has --production.
 *   DATABASE_URL / DATABASE_URL_PRODUCTION                       the shared project (learn-mcp)
 *   ENTERPRISE_DATABASE_URL / ENTERPRISE_DATABASE_URL_PRODUCTION the dedicated project (stockroom-enterprise)
 */
export function databaseUrl(database: TenantDatabase = selectedDatabase(), production = process.argv.includes("--production")): string {
  // Step 18: --staging picks the staging branch (step-18-staging) over the others.
  const suffix = STAGING ? "_STAGING" : production ? "_PRODUCTION" : "";
  const key = `${database.envPrefix}DATABASE_URL${suffix}`;
  const value = process.env[key] ?? readEnvFile(key);
  if (value) return value;
  throw new Error(`Set ${key} (in the git-ignored .env) to the owner's Neon connection string of the ${database.name} database's branch.`);
}
