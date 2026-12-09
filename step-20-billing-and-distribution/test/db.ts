import { env } from "cloudflare:workers";
import { Client } from "pg";

// Direct database access for test setup and checks, as each of the three roles
// (see test/database-url.ts). Tools never use these: they go through forTenant.

type Role = "owner" | "connector" | "superuser";
/** Which tenant database: the shared one, or the dedicated (enterprise) one. */
export type Database = "shared" | "enterprise";

const urlsByDatabase: Record<Database, Record<Role, () => string>> = {
  shared: {
    owner: () => env.TEST_OWNER_URL,
    connector: () => env.HYPERDRIVE.connectionString,
    superuser: () => env.TEST_SUPERUSER_URL,
  },
  enterprise: {
    owner: () => env.TEST_ENTERPRISE_OWNER_URL,
    connector: () => env.HYPERDRIVE_ENTERPRISE.connectionString,
    superuser: () => env.TEST_ENTERPRISE_SUPERUSER_URL,
  },
};
const urls = urlsByDatabase.shared;

/**
 * Runs SQL as `role` in one transaction. With `orgId`, the company is set the way
 * forTenant sets it; with null, no company is set (row-level security then shows
 * nothing). Rolls back with `rollback: true`, to try something without keeping it.
 */
export async function sqlAs<T = Record<string, unknown>>(
  role: Role,
  orgId: string | null,
  text: string,
  params: unknown[] = [],
  options: { rollback?: boolean; database?: Database } = {},
): Promise<T[]> {
  const client = new Client({ connectionString: urlsByDatabase[options.database ?? "shared"][role]() });
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("BEGIN");
    if (orgId !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await client.query(text, params);
    await client.query(options.rollback ? "ROLLBACK" : "COMMIT");
    return result.rows as T[];
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

/** A plain connection as `role`, for checks that call the query functions directly. */
export async function withClient<T>(role: Role, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: urls[role]() });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/**
 * A tiny, hand-checkable data set for one company, loaded as the owner with the
 * company set (row-level security is forced, so the owner must set it too):
 *   Rice (Grains, list 100) and Tea (Drinks, list 50)
 *   Asim (Karachi):  A-1 on 2026-01-10: 2 Rice at 90 (before a price rise) + 1 Tea at 50 = 230
 *                    A-2 on 2026-02-05: 1 Rice at 100                              = 100
 *   Bina (Lahore):   A-3 on 2026-02-20: 4 Tea at 50                               = 200
 * So January = 230, February = 300, total 530; Asim 330, Bina 200.
 */
export async function loadFixture(orgId: string, plan: "free" | "pro" | "team" = "team") {
  const owner = (text: string) => sqlAs("owner", orgId, text, [orgId]);
  // Step 20: fixture companies are on Team, so tests about reports, imports and
  // tasks aren't stopped by the Free plan's limit or its cost confirmation.
  // test/billing.test.ts tests the plans themselves, mostly on Free.
  await setPlanForTests(orgId, plan);
  await owner(
    `WITH c AS (INSERT INTO categories (org_id, name) VALUES ($1, 'Grains'), ($1, 'Drinks') RETURNING category_id, name)
     INSERT INTO products (org_id, category_id, name, list_price)
     SELECT $1, category_id, CASE name WHEN 'Grains' THEN 'Rice' ELSE 'Tea' END, CASE name WHEN 'Grains' THEN 100 ELSE 50 END FROM c`,
  );
  await owner(`INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Asim', 'asim@example.pk', 'Karachi'), ($1, 'Bina', 'bina@example.pk', 'Lahore')`);
  await owner(
    `INSERT INTO orders (org_id, order_ref, customer_id, order_date)
     SELECT $1, v.ref, c.customer_id, v.d::date FROM (VALUES ('A-1', 'asim@example.pk', '2026-01-10'), ('A-2', 'asim@example.pk', '2026-02-05'), ('A-3', 'bina@example.pk', '2026-02-20')) v(ref, email, d)
     JOIN customers c ON c.org_id = $1 AND c.email = v.email`,
  );
  await owner(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, o.order_id, p.product_id, v.q, v.price FROM (VALUES ('A-1', 'Rice', 2, 90), ('A-1', 'Tea', 1, 50), ('A-2', 'Rice', 1, 100), ('A-3', 'Tea', 4, 50)) v(ref, product, q, price)
     JOIN orders o ON o.org_id = $1 AND o.order_ref = v.ref JOIN products p ON p.org_id = $1 AND p.name = v.product`,
  );
  // The same sales as a flat sheet, with Asim's city typed two ways and A-1 packed into one row.
  await owner(
    `INSERT INTO staging.flat_sales (org_id, order_ref, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
     VALUES ($1, 'A-1', '2026-01-10', 'Asim', 'asim@example.pk', 'Hyderabad', 'Rice; Tea', 'Grains; Drinks', '90; 50', '2; 1'),
            ($1, 'A-2', '2026-02-05', 'Asim', 'asim@example.pk', 'Karachi', 'Rice', 'Grains', '100', '1'),
            ($1, 'A-3', '2026-02-20', 'Bina', 'bina@example.pk', 'Lahore', 'Tea', 'Drinks', '50', '4')`,
  );
}

/**
 * Puts a company on a plan as if Stripe had confirmed it long ago (event time
 * 2000-01-01, so any real test event is newer). Must run before the company's
 * first tool call: the usage object reads the plan from Neon only once.
 */
export async function setPlanForTests(orgId: string, plan: "free" | "pro" | "team") {
  if (plan === "free") return;
  await sqlAs(
    "owner",
    orgId,
    `INSERT INTO billing_plan_changes (org_id, plan, status, stripe_event_id, event_created)
     VALUES ($1, $2, 'active', 'evt_testfixture' || substr(md5($1), 1, 12), '2000-01-01T00:00:00Z')`,
    [orgId, plan],
  );
}

/**
 * Fills the missing embeddings of one company (policy passages and product
 * descriptions) with the offline test embedder, as the owner with the company set,
 * which is what `npm run embed` does with bge-m3. Lets a test give "demo" real
 * vectors, so a search that lost its company would find demo's rows.
 */
export async function embedForTests(orgId: string, database: Database = "shared") {
  const { testEmbedVector, toVectorLiteral } = await import("../src/embed");
  const run = <T>(text: string, params: unknown[] = []) => sqlAs<T>("owner", orgId, text, [orgId, ...params], { database });
  const passages = await run<{ document_id: string; version: number; line: number; content: string }>(
    "SELECT document_id, version, line, content FROM policy_passages WHERE org_id = $1 AND embedding IS NULL",
  );
  for (const p of passages) {
    await run("UPDATE policy_passages SET embedding = $5::vector WHERE org_id = $1 AND document_id = $2 AND version = $3 AND line = $4", [
      p.document_id, p.version, p.line, toVectorLiteral(testEmbedVector(p.content)),
    ]);
  }
  const products = await run<{ product_id: number; description: string }>(
    "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL AND description_embedding IS NULL",
  );
  for (const p of products) {
    await run("UPDATE products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2", [p.product_id, toVectorLiteral(testEmbedVector(p.description))]);
  }
}
