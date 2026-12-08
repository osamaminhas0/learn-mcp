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
//   DATABASE_URL             the owner role on the dev branch (step-06-dev), the default
//   DATABASE_URL_PRODUCTION  the owner role on the production branch (step-06)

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
 * The owner's connection string for the branch to change: the dev branch by
 * default, or production when the command line has --production.
 */
export function databaseUrl(): string {
  const key = process.argv.includes("--production") ? "DATABASE_URL_PRODUCTION" : "DATABASE_URL";
  const value = process.env[key] ?? readEnvFile(key);
  if (value) return value;
  throw new Error(`Set ${key} (in the git-ignored .env) to the owner's Neon connection string of the branch to change.`);
}
