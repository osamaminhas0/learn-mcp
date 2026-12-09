// npm run db:explain-search [-- --production] [--enterprise]
//
// Shows how Postgres runs the policy search (EXPLAIN ANALYZE), as the owner with
// the sample company set: first as planned, then with scans and sorts discouraged
// to show the HNSW index CAN be used. At a few dozen passages Postgres prefers the
// company's primary-key range and a sort, because reading one page is cheaper than
// walking the index; the index pays off at tens of thousands of rows (NOTES.md).
import pg from "pg";
import { databaseUrl } from "./migrations.ts";

const client = new pg.Client({ connectionString: databaseUrl() });
client.on("error", (error) => console.error("database connection error:", error.message));
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', 'demo', true)");
  // Any stored vector stands in for a question's vector.
  const { rows: [probe] } = await client.query<{ v: string }>("SELECT embedding::text AS v FROM policy_passages WHERE org_id = 'demo' AND embedding IS NOT NULL LIMIT 1");
  if (!probe) throw new Error("No embedded passages yet: run npm run embed first.");
  const { rows: [count] } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM policy_passages");
  const query = `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF, BUFFERS OFF)
    SELECT document_id, line FROM policy_passages WHERE org_id = 'demo' ORDER BY embedding <=> $1::vector LIMIT 3`;
  const show = async () => {
    // The plan repeats the 1,024-number vector; shorten it so the plan stays readable.
    for (const r of (await client.query(query, [probe.v])).rows) {
      console.log("  " + String(r["QUERY PLAN"]).replace(/'\[[^\]]+\]'/g, "'[...1024 numbers]'"));
    }
  };
  console.log(`${count.n} passages visible to the sample company.\n\nAs planned:`);
  await show();
  await client.query("SET LOCAL enable_seqscan = off");
  await client.query("SET LOCAL enable_bitmapscan = off");
  await client.query("SET LOCAL enable_sort = off");
  console.log("\nWith scans and sorts discouraged (shows the HNSW index is usable):");
  await show();
  await client.query("ROLLBACK");
} finally {
  await client.end();
}
