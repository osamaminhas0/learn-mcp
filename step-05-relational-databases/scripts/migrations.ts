// The migration runner, used by `npm run db:migrate` and by the tests' setup.
// It applies the numbered SQL files in db/migrations/ in order, each one once,
// each inside its own transaction, and records what ran in schema_migrations.
// It runs in Node on your machine, never in the Worker: the Worker only reads.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Client } from "pg";

// Paths as strings: the Workers and Node type definitions disagree about URL.
export const MIGRATIONS_DIR = fileURLToPath(new URL("../db/migrations/", import.meta.url).href);
const DEV_VARS = fileURLToPath(new URL("../.dev.vars", import.meta.url).href);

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

/** DATABASE_URL from the environment, or else from this step's git-ignored .dev.vars. */
export function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const vars = readFileSync(DEV_VARS, "utf8");
    const line = vars.split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
    const value = line?.slice("DATABASE_URL=".length).trim();
    if (value) return value;
  } catch {
    // no .dev.vars: fall through to the error below
  }
  throw new Error("Set DATABASE_URL (or put it in .dev.vars) to the Neon connection string of the branch to change.");
}
