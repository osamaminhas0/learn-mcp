// npm run embed [-- --production] [--test]
//
// Gives every company its sales policies and fills every missing embedding, in
// BOTH tenant databases:
//   - the shared database: "demo" and every shared-tier company get the standard
//     policy set (policies/standard);
//   - the dedicated database: its "demo" copy and every dedicated company get the
//     enterprise set (policies/enterprise), as Stockroom's enterprise client has
//     its own rules;
//   - products with no description get the sample company's description for the
//     same product name, then every description gets its embedding.
//
// It runs as the OWNER, one transaction per company with that company set, so
// row-level security still applies. It is safe to run again: a document whose
// text hasn't changed is skipped (same content hash), and only empty vectors are
// filled. Companies come from this step's D1 sign-in database (--remote with
// --production, else the local one of `npm run dev`); placement from the tenants table.
// Embeddings come from bge-m3 on Workers AI through your `wrangler login`
// (scripts/wrangler.ai.jsonc), or from the offline test embedder with --test.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { getPlatformProxy } from "wrangler";
import { splitRules, testEmbedder, toVectorLiteral, workersAiEmbedder, type Embedder } from "../src/embed.ts";
import { databaseUrl, TENANT_DATABASES, type TenantDatabase } from "./migrations.ts";

const production = process.argv.includes("--production");
const useTest = process.argv.includes("--test");

const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url).href);

/** Every company id in the sign-in database. */
function companies(): string[] {
  try {
    const output = execFileSync(
      process.execPath,
      [wrangler, "d1", "execute", "learn-mcp-step-14-auth", production ? "--remote" : "--local", "--json", "--command", "SELECT id FROM organization"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return (JSON.parse(output) as { results: { id: string }[] }[])[0].results.map((r) => r.id);
  } catch {
    // A local D1 that `npm run dev` hasn't set up yet has no tables: only the sample company then.
    console.log("No companies found in the sign-in database yet; embedding the sample company only.");
    return [];
  }
}

interface PolicyFile {
  documentId: string;
  title: string;
  content: string;
}

function policySet(name: "standard" | "enterprise"): PolicyFile[] {
  const dir = fileURLToPath(new URL(`../policies/${name}/`, import.meta.url).href);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => {
      const content = readFileSync(dir + f, "utf8");
      return { documentId: f.replace(/\.md$/, ""), title: splitRules(content).title ?? f, content };
    });
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** One company in one database, in one transaction with the company set. */
async function embedCompany(client: pg.Client, embedder: Embedder, orgId: string, policies: PolicyFile[]) {
  const stats = { documents: 0, passages: 0, products: 0 };
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

    for (const doc of policies) {
      const hash = await sha256(doc.content);
      const { rows } = await client.query<{ version: number; content_hash: string }>(
        "SELECT version, content_hash FROM policy_documents WHERE org_id = $1 AND document_id = $2 ORDER BY version DESC LIMIT 1",
        [orgId, doc.documentId],
      );
      if (rows[0]?.content_hash === hash) continue;
      const version = (rows[0]?.version ?? 0) + 1;
      const { rules } = splitRules(doc.content);
      const vectors = await embedder.embed(rules.map((r) => r.content));
      await client.query(
        "INSERT INTO policy_documents (org_id, document_id, version, title, content_hash, created_by) VALUES ($1, $2, $3, $4, $5, 'npm run embed')",
        [orgId, doc.documentId, version, doc.title, hash],
      );
      for (let i = 0; i < rules.length; i++) {
        await client.query(
          "INSERT INTO policy_passages (org_id, document_id, version, line, content, embedding) VALUES ($1, $2, $3, $4, $5, $6::vector)",
          [orgId, doc.documentId, version, rules[i].line, rules[i].content, toVectorLiteral(vectors[i])],
        );
      }
      stats.documents++;
    }

    // Passages stored without a vector (the migration's sample rows).
    const empty = await client.query<{ document_id: string; version: number; line: number; content: string }>(
      "SELECT document_id, version, line, content FROM policy_passages WHERE org_id = $1 AND embedding IS NULL",
      [orgId],
    );
    if (empty.rows.length) {
      const vectors = await embedder.embed(empty.rows.map((r) => r.content));
      for (let i = 0; i < empty.rows.length; i++) {
        const r = empty.rows[i];
        await client.query(
          "UPDATE policy_passages SET embedding = $5::vector WHERE org_id = $1 AND document_id = $2 AND version = $3 AND line = $4",
          [orgId, r.document_id, r.version, r.line, toVectorLiteral(vectors[i])],
        );
      }
      stats.passages = empty.rows.length;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return stats;
}

/** Descriptions copied from the sample company (by product name), then embedded. */
async function embedProducts(client: pg.Client, embedder: Embedder, orgId: string): Promise<number> {
  await client.query("BEGIN");
  try {
    if (orgId !== "demo") {
      await client.query("SELECT set_config('app.tenant_id', 'demo', true)");
      const { rows: demo } = await client.query<{ name: string; description: string }>(
        "SELECT name, description FROM products WHERE org_id = 'demo' AND description IS NOT NULL",
      );
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      await client.query(
        `UPDATE products p SET description = x.description FROM jsonb_to_recordset($2::jsonb) AS x(name text, description text)
          WHERE p.org_id = $1 AND p.name = x.name AND p.description IS NULL`,
        [orgId, JSON.stringify(demo)],
      );
    } else {
      await client.query("SELECT set_config('app.tenant_id', 'demo', true)");
    }
    const { rows } = await client.query<{ product_id: number; description: string }>(
      "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL AND description_embedding IS NULL",
      [orgId],
    );
    if (rows.length) {
      const vectors = await embedder.embed(rows.map((r) => r.description));
      for (let i = 0; i < rows.length; i++) {
        await client.query("UPDATE products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2", [
          orgId, rows[i].product_id, toVectorLiteral(vectors[i]),
        ]);
      }
    }
    await client.query("COMMIT");
    return rows.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function connect(database: TenantDatabase): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: databaseUrl(database, production) });
  client.on("error", (error) => console.error("database connection error:", error.message));
  await client.connect();
  return client;
}

const proxy = useTest ? null : await getPlatformProxy<{ AI: Ai }>({ configPath: "scripts/wrangler.ai.jsonc", remoteBindings: true });
const embedder = proxy ? workersAiEmbedder(proxy.env.AI) : testEmbedder();
const [sharedDb, dedicatedDb] = TENANT_DATABASES;

try {
  const orgIds = companies();
  // Placement: which companies are dedicated (the tenants table, in the shared database).
  const shared = await connect(sharedDb);
  const dedicated = new Set<string>();
  for (const orgId of orgIds) {
    await shared.query("BEGIN");
    await shared.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows } = await shared.query("SELECT 1 FROM tenants WHERE org_id = $1 AND tier = 'dedicated'", [orgId]);
    await shared.query("COMMIT");
    if (rows.length) dedicated.add(orgId);
  }
  await shared.end();

  const plan: [TenantDatabase, "standard" | "enterprise", string[]][] = [
    [sharedDb, "standard", ["demo", ...orgIds.filter((id) => !dedicated.has(id))]],
    [dedicatedDb, "enterprise", ["demo", ...orgIds.filter((id) => dedicated.has(id))]],
  ];
  console.log(`Embedder: ${embedder.name}. Branch: ${production ? "production" : "dev"}.`);
  for (const [database, set, ids] of plan) {
    const client = await connect(database);
    try {
      const policies = policySet(set);
      for (const orgId of ids) {
        const stats = await embedCompany(client, embedder, orgId, policies);
        const products = await embedProducts(client, embedder, orgId);
        // Company ids are opaque, so print only a short prefix.
        console.log(`${database.name} / ${orgId === "demo" ? "demo" : orgId.slice(0, 6) + "…"} (${set}): ${stats.documents} documents added, ${stats.passages} passages filled, ${products} products embedded`);
      }
    } finally {
      await client.end();
    }
  }
} finally {
  await proxy?.dispose();
}
