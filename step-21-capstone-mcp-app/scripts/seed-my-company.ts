// npm run db:seed -- <your-sign-in-email> [--production | --staging] [--test-embedder]
//
// Loads a demo stockroom into YOUR company, so your signed-in account sees data in
// Claude and ChatGPT: 10 products (four of them low), two suppliers with prices,
// opening stock, and the two supplier terms documents in terms/ (embedded with
// bge-m3 on Workers AI, through your `wrangler login`).
//
// It finds your company in this step's D1 sign-in database (account 3, with the
// token in ../.env.account3), then writes as the owner role in one transaction per
// company. Neon's owner role has BYPASSRLS (checked 2026-12-10), so row-level
// security does NOT guard these writes: every statement names org_id itself. The
// Worker never uses this role; it connects as app_connector, which has no BYPASSRLS.
// Safe to run twice: everything is keyed (SKU, supplier email, a dedupe key per
// opening count, a content hash per document) and skipped when it exists.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { splitRules, testEmbedder, workersAiEmbedder, type Embedder } from "../src/embed.ts";
import { d1Target, databaseUrl } from "./migrations.ts";

const email = process.argv[2];
if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(email)) {
  console.error("Usage: npm run db:seed -- you@example.com --production   (the email you signed in with)");
  process.exit(1);
}
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url).href);

/** Account 3's token and ID, for the D1 lookup only (the Workers AI proxy uses `wrangler login`). */
function account3Env(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  try {
    for (const line of readFileSync(here("../../.env.account3"), "utf8").split(/\r?\n/)) {
      const m = /^(CLOUDFLARE_[A-Z_]+)=(.*)$/.exec(line.trim());
      if (m) env[m[1]] = m[2];
    }
  } catch {
    // No file: wrangler uses whatever login this machine has.
  }
  return env;
}

// Run Wrangler with Node directly (no shell), so the SQL stays one argument on Windows too.
const wrangler = here("../node_modules/wrangler/bin/wrangler.js");
const output = execFileSync(
  process.execPath,
  [
    wrangler, "d1", "execute", ...d1Target(false), "--json", "--command",
    `SELECT m.organizationId AS org_id, o.name AS org_name, m.role AS role FROM member m
     JOIN user u ON u.id = m.userId JOIN organization o ON o.id = m.organizationId
     WHERE lower(u.email) = lower('${email}') ORDER BY m.createdAt`,
  ],
  { encoding: "utf8", env: account3Env() },
);
const companies = (JSON.parse(output) as { results: { org_id: string; org_name: string; role: string }[] }[])[0].results;
if (!companies.length) throw new Error(`No user with the email ${email} has a company yet. Connect the server once and sign up first.`);

//               SKU          name                    unit      reorder pt / qty  cost   opening count
const PRODUCTS: [string, string, string, number, number, number, number][] = [
  ["RICE-5KG", "Basmati rice 5 kg", "bag", 10, 40, 1200, 7],
  ["RICE-25KG", "Basmati rice 25 kg", "sack", 4, 10, 5600, 9],
  ["OIL-1L", "Cooking oil 1 L", "bottle", 15, 30, 600, 12],
  ["OIL-5L", "Cooking oil 5 L", "can", 6, 12, 2850, 3],
  ["SUGAR-1KG", "Sugar 1 kg", "pack", 25, 60, 165, 80],
  ["FLOUR-10KG", "Wheat flour 10 kg", "bag", 8, 20, 1350, 15],
  ["DAL-1KG", "Lentils (daal masoor) 1 kg", "pack", 12, 30, 320, 9],
  ["TEA-500", "Black tea 500 g", "pack", 20, 50, 450, 60],
  ["TEA-GRN-100", "Green tea 100 bags", "box", 10, 24, 520, 22],
  ["SALT-800", "Iodised salt 800 g", "pack", 15, 40, 70, 48],
];
const SUPPLIERS: [string, string, number][] = [
  ["Karachi Grains", "orders@karachi-grains.example", 3],
  ["Lahore Tea House", "sales@lahore-tea.example", 5],
];
//                supplier email                  SKU          price
const PRICES: [string, string, number][] = [
  ["orders@karachi-grains.example", "RICE-5KG", 1150], ["orders@karachi-grains.example", "RICE-25KG", 5400],
  ["orders@karachi-grains.example", "OIL-1L", 580], ["orders@karachi-grains.example", "OIL-5L", 2750],
  ["orders@karachi-grains.example", "SUGAR-1KG", 158], ["orders@karachi-grains.example", "FLOUR-10KG", 1290],
  ["orders@karachi-grains.example", "DAL-1KG", 305], ["orders@karachi-grains.example", "SALT-800", 64],
  ["sales@lahore-tea.example", "TEA-500", 430], ["sales@lahore-tea.example", "TEA-GRN-100", 495],
];
const DOCUMENTS = [
  { id: "karachi-grains-terms", supplier: "orders@karachi-grains.example", title: "Karachi Grains: trade terms", file: "../terms/karachi-grains-terms.md" },
  { id: "lahore-tea-terms", supplier: "sales@lahore-tea.example", title: "Lahore Tea House: trade terms", file: "../terms/lahore-tea-terms.md" },
];

// Embed the documents once, before any transaction opens.
let embedder: Embedder;
let dispose = async () => {};
if (process.argv.includes("--test-embedder")) {
  embedder = testEmbedder();
} else {
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy<{ AI: Ai }>({ configPath: "scripts/wrangler.ai.jsonc", remoteBindings: true });
  embedder = workersAiEmbedder(proxy.env.AI);
  dispose = () => proxy.dispose();
}
const docs = [];
for (const doc of DOCUMENTS) {
  const content = readFileSync(here(doc.file), "utf8");
  const { rules } = splitRules(content);
  const vectors = await embedder.embed(rules.map((r) => r.content));
  docs.push({ ...doc, rules, vectors, hash: createHash("sha256").update(content).digest("hex") });
}
await dispose();

const client = new pg.Client({ connectionString: databaseUrl() });
client.on("error", (error) => console.error("database connection error:", error.message));
await client.connect();
try {
  for (const { org_id, org_name } of companies) {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [org_id]);
      for (const [sku, name, unit, point, qty, cost] of PRODUCTS) {
        await client.query(
          "INSERT INTO products (org_id, sku, name, unit, reorder_point, reorder_qty, unit_cost) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (org_id, sku) DO NOTHING",
          [org_id, sku, name, unit, point, qty, cost],
        );
      }
      for (const [name, mail, lead] of SUPPLIERS) {
        await client.query("INSERT INTO suppliers (org_id, name, email, lead_time_days) VALUES ($1,$2,$3,$4) ON CONFLICT (org_id, email) DO NOTHING", [org_id, name, mail, lead]);
      }
      for (const [mail, sku, price] of PRICES) {
        // Prices are append-only: add one only if this supplier has no price for the product yet.
        await client.query(
          `INSERT INTO supplier_prices (org_id, supplier_id, product_id, unit_price)
           SELECT $1, s.id, p.id, $4 FROM suppliers s JOIN products p ON p.org_id = $1 AND p.sku = $3
           WHERE s.org_id = $1 AND s.email = $2
             AND NOT EXISTS (SELECT 1 FROM supplier_prices x WHERE x.org_id = $1 AND x.supplier_id = s.id AND x.product_id = p.id)`,
          [org_id, mail, sku, price],
        );
      }
      for (const [sku, , , , , , onHand] of PRODUCTS) {
        await client.query(
          `INSERT INTO stock_movements (org_id, product_id, quantity, kind, reason, dedupe_key, created_by)
           SELECT $1, p.id, $3, 'count', 'opening count (demo data)', 'seed:opening:' || $2, 'seed' FROM products p WHERE p.org_id = $1 AND p.sku = $2
           ON CONFLICT (org_id, dedupe_key) DO NOTHING`,
          [org_id, sku, onHand],
        );
      }
      let added = 0;
      for (const doc of docs) {
        const { rows } = await client.query<{ version: number; content_hash: string }>(
          "SELECT version, content_hash FROM supplier_documents WHERE org_id = $1 AND document_id = $2 ORDER BY version DESC LIMIT 1",
          [org_id, doc.id],
        );
        if (rows[0]?.content_hash === doc.hash) continue;
        const version = (rows[0]?.version ?? 0) + 1;
        await client.query(
          `INSERT INTO supplier_documents (org_id, document_id, version, supplier_id, title, content_hash, created_by)
           SELECT $1, $2, $3, s.id, $4, $5, 'seed' FROM suppliers s WHERE s.org_id = $1 AND s.email = $6`,
          [org_id, doc.id, version, doc.title, doc.hash, doc.supplier],
        );
        for (let i = 0; i < doc.rules.length; i++) {
          await client.query("INSERT INTO supplier_passages (org_id, document_id, version, line, content, embedding) VALUES ($1,$2,$3,$4,$5,$6::vector)", [
            org_id, doc.id, version, doc.rules[i].line, doc.rules[i].content, `[${doc.vectors[i].join(",")}]`,
          ]);
        }
        added++;
      }
      await client.query("COMMIT");
      console.log(`${org_name} (${org_id}): demo stockroom loaded (${PRODUCTS.length} products, ${SUPPLIERS.length} suppliers, ${added} new terms document(s)).`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  await client.end();
}
