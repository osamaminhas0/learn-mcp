// Only for Better Auth's schema CLI, never deployed:
//   npx auth generate --config scripts/auth-schema.ts --output migrations/<n>_better_auth.sql
// It builds the same auth setup as the Worker, but on an empty in-memory SQLite
// database, so the CLI can compare it with the plugins' tables and write the SQL
// that we then apply to D1 with `wrangler d1 migrations apply`.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth-config";

export const auth = createAuth({
  baseURL: "http://localhost:8787",
  secret: "schema-generation-only-not-a-real-secret-3f9a",
  database: new DatabaseSync(":memory:"),
});
