import { env } from "cloudflare:workers";
import { Client } from "pg";

// Direct database access for test setup and checks, as each of the three roles
// (see test/database-url.ts). Tools never use these: they go through forTenant.

type Role = "owner" | "connector" | "superuser";

const urls: Record<Role, () => string> = {
  owner: () => env.TEST_OWNER_URL,
  connector: () => env.HYPERDRIVE.connectionString,
  superuser: () => env.TEST_SUPERUSER_URL,
};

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
  options: { rollback?: boolean } = {},
): Promise<T[]> {
  const client = new Client({ connectionString: urls[role]() });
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
 * A tiny, hand-checkable inventory for one company, loaded as the owner with the
 * company set (row-level security is forced, so the owner must set it too):
 *
 *   SKU      name              reorder point / qty   unit cost   movements        on hand
 *   RICE-5KG Basmati rice 5 kg       10 / 40            1200     +25 count, -18 sale    7  (low)
 *   TEA-500  Black tea 500 g         20 / 50             450     +60 count             60
 *   OIL-1L   Cooking oil 1 L         15 / 30             600     +12 count             12  (low)
 *
 * Low means on hand <= reorder point. Stock value = 7*1200 + 60*450 + 12*600 = 42,600.
 * Suppliers: Karachi Grains (3 days; rice 1150, oil 580) and Lahore Tea House
 * (5 days; tea 430). Returns the IDs, for tests that need them.
 */
export async function loadFixture(orgId: string) {
  const owner = <T = Record<string, unknown>>(text: string) => sqlAs<T>("owner", orgId, text, [orgId]);
  await owner(
    `INSERT INTO products (org_id, sku, name, unit, reorder_point, reorder_qty, unit_cost) VALUES
       ($1, 'RICE-5KG', 'Basmati rice 5 kg', 'bag', 10, 40, 1200),
       ($1, 'TEA-500', 'Black tea 500 g', 'pack', 20, 50, 450),
       ($1, 'OIL-1L', 'Cooking oil 1 L', 'bottle', 15, 30, 600)`,
  );
  await owner(
    `INSERT INTO suppliers (org_id, name, email, lead_time_days) VALUES
       ($1, 'Karachi Grains', 'orders@karachi-grains.example', 3),
       ($1, 'Lahore Tea House', 'sales@lahore-tea.example', 5)`,
  );
  await owner(
    `INSERT INTO supplier_prices (org_id, supplier_id, product_id, unit_price)
     SELECT $1, s.id, p.id, v.price FROM (VALUES
       ('orders@karachi-grains.example', 'RICE-5KG', 1150), ('orders@karachi-grains.example', 'OIL-1L', 580),
       ('sales@lahore-tea.example', 'TEA-500', 430)) v(email, sku, price)
     JOIN suppliers s ON s.org_id = $1 AND s.email = v.email JOIN products p ON p.org_id = $1 AND p.sku = v.sku`,
  );
  await owner(
    `INSERT INTO stock_movements (org_id, product_id, quantity, kind, reason, created_by)
     SELECT $1, p.id, v.q, v.kind, v.reason, 'fixture' FROM (VALUES
       ('RICE-5KG', 25, 'count', 'opening count'), ('RICE-5KG', -18, 'sale', 'shop sales'),
       ('TEA-500', 60, 'count', 'opening count'), ('OIL-1L', 12, 'count', 'opening count')) v(sku, q, kind, reason)
     JOIN products p ON p.org_id = $1 AND p.sku = v.sku`,
  );
  const products = await owner<{ id: string; sku: string }>("SELECT id, sku FROM products WHERE org_id = $1");
  const suppliers = await owner<{ id: string; email: string }>("SELECT id, email FROM suppliers WHERE org_id = $1");
  const product = (sku: string) => Number(products.find((p) => p.sku === sku)!.id);
  const supplier = (email: string) => Number(suppliers.find((s) => s.email === email)!.id);
  return {
    rice: product("RICE-5KG"),
    tea: product("TEA-500"),
    oil: product("OIL-1L"),
    karachiGrains: supplier("orders@karachi-grains.example"),
    lahoreTea: supplier("sales@lahore-tea.example"),
  };
}
