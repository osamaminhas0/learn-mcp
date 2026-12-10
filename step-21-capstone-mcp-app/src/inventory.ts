import type { Client } from "pg";
import { z } from "zod";
import { forTenant, ToolProblem } from "./db";
import type { TenantContext } from "./tenant";

// Stock and suppliers. Every query runs through forTenant, so row-level security
// limits it to the caller's company; the `org_id = $1` in each WHERE clause is a
// second wall and lets Postgres use the (org_id, ...) indexes.
//
// Stock on hand is never stored: it is the sum of stock_movements (the
// stock_on_hand view), so it can't disagree with the movements that made it.

type Ctx = Pick<TenantContext, "orgId">;
type WriteCtx = Pick<TenantContext, "orgId" | "userId">;

/**
 * A transaction-scoped advisory lock on a text key: the next caller with the same
 * key waits until this transaction ends. The key starts with the company, so two
 * companies never wait on each other.
 */
export async function lockKey(db: Client, key: string): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
}

/** A product's SKU as a person types it: letters, digits, dot, dash, underscore. */
export const skuArg = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/)
  .describe("The product's SKU, e.g. RICE-5KG (show_stock lists them).");

export const stockRowSchema = z.object({
  sku: z.string(),
  name: z.string(),
  unit: z.string(),
  on_hand: z.number().int(),
  reorder_point: z.number().int(),
  reorder_qty: z.number().int(),
  unit_cost: z.number(),
  low: z.boolean().describe("true when on_hand is below reorder_point"),
});
export type StockRow = z.infer<typeof stockRowSchema>;

interface StockDbRow {
  sku: string;
  name: string;
  unit: string;
  on_hand: number;
  reorder_point: number;
  reorder_qty: number;
  unit_cost: string;
}

const toStockRow = (r: StockDbRow): StockRow => ({
  sku: r.sku,
  name: r.name,
  unit: r.unit,
  on_hand: r.on_hand,
  reorder_point: r.reorder_point,
  reorder_qty: r.reorder_qty,
  unit_cost: Number(r.unit_cost),
  low: r.on_hand < r.reorder_point,
});

/** Escapes LIKE's wildcards, so a search for "50%" means the text "50%". */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Stock on hand per product, lowest first relative to its reorder point.
 * `search` matches the SKU or the name; `lowOnly` keeps products below their reorder point.
 */
export async function showStock(ctx: Ctx, options: { search?: string; lowOnly?: boolean; limit: number }): Promise<{ products: StockRow[]; total: number }> {
  return forTenant(
    ctx,
    async (db) => {
      const { rows } = await db.query<StockDbRow & { total: number }>(
        `SELECT sku, name, unit, on_hand, reorder_point, reorder_qty, unit_cost, count(*) OVER ()::int AS total
           FROM stock_on_hand
          WHERE org_id = $1
            AND ($2::text IS NULL OR sku ILIKE $2 OR name ILIKE $2)
            AND (NOT $3 OR on_hand < reorder_point)
          ORDER BY (on_hand < reorder_point) DESC, on_hand::numeric / nullif(reorder_point, 0) NULLS LAST, sku
          LIMIT $4`,
        [ctx.orgId, options.search ? likePattern(options.search) : null, options.lowOnly ?? false, options.limit],
      );
      return { products: rows.map(toStockRow), total: rows[0]?.total ?? 0 };
    },
    { readOnly: true },
  );
}

export const supplierSchema = z.object({
  name: z.string(),
  email: z.string(),
  lead_time_days: z.number().int(),
  products: z.array(z.object({ sku: z.string(), name: z.string(), unit_price: z.number() })),
});
export type Supplier = z.infer<typeof supplierSchema>;

/** Suppliers with what each sells at its current price (the newest price row). */
export async function listSuppliers(ctx: Ctx): Promise<Supplier[]> {
  return forTenant(
    ctx,
    async (db) => {
      const { rows } = await db.query<{ id: string; name: string; email: string; lead_time_days: number; sku: string | null; product: string | null; unit_price: string | null }>(
        `SELECT s.id, s.name, s.email, s.lead_time_days, cur.sku, cur.product, cur.unit_price
           FROM suppliers s
           LEFT JOIN LATERAL (
             SELECT DISTINCT ON (sp.product_id) p.sku, p.name AS product, sp.unit_price
               FROM supplier_prices sp JOIN products p ON p.org_id = sp.org_id AND p.id = sp.product_id
              WHERE sp.org_id = s.org_id AND sp.supplier_id = s.id
              ORDER BY sp.product_id, sp.valid_from DESC, sp.id DESC
           ) cur ON true
          WHERE s.org_id = $1
          ORDER BY s.name, cur.sku`,
        [ctx.orgId],
      );
      const byId = new Map<string, Supplier>();
      for (const r of rows) {
        const supplier = byId.get(r.id) ?? { name: r.name, email: r.email, lead_time_days: r.lead_time_days, products: [] };
        if (r.sku && r.product && r.unit_price !== null) supplier.products.push({ sku: r.sku, name: r.product, unit_price: Number(r.unit_price) });
        byId.set(r.id, supplier);
      }
      return [...byId.values()];
    },
    { readOnly: true },
  );
}

export const movementResultSchema = z.object({
  sku: z.string(),
  kind: z.enum(["adjustment", "count"]),
  change: z.number().int().describe("What was added (+) or taken away (-). 0 when a count matched the stock."),
  on_hand_before: z.number().int(),
  on_hand_after: z.number().int(),
});
export type MovementResult = z.infer<typeof movementResultSchema>;

/**
 * Records a stock change a person made: an adjustment (a signed quantity, e.g.
 * -2 for broken bottles) or a count (the quantity counted on the shelf; the
 * difference from the stock on hand is recorded). A count that matches records
 * nothing. Stock can't go below zero.
 */
export async function recordStockMovement(
  ctx: WriteCtx,
  input: { sku: string; kind: "adjustment" | "count"; quantity: number; reason: string },
): Promise<MovementResult> {
  return forTenant(ctx, async (db) => {
    const { rows } = await db.query<{ id: string }>("SELECT id FROM products WHERE org_id = $1 AND sku = $2", [ctx.orgId, input.sku]);
    if (!rows[0]) throw new ToolProblem(`There is no product with SKU "${input.sku}". Call show_stock to see the SKUs.`);
    return applyMovement(db, ctx.orgId, { ...input, productId: rows[0].id, actor: ctx.userId });
  });
}

/**
 * One adjustment or count, inside the caller's transaction (the tool's, or an
 * import batch's savepoint). A dedupe key makes a retried write add nothing.
 */
export async function applyMovement(
  db: Client,
  orgId: string,
  input: { productId: string; sku: string; kind: "adjustment" | "count"; quantity: number; reason: string; actor: string; dedupeKey?: string },
): Promise<MovementResult> {
  // One change per product at a time, so two counts can't both compute from the
  // same stock. An advisory lock, not FOR UPDATE: the connector has no UPDATE right.
  await lockKey(db, `stock:${orgId}:${input.productId}`);
  const stock = await db.query<{ on_hand: number }>("SELECT on_hand FROM stock_on_hand WHERE org_id = $1 AND product_id = $2", [orgId, input.productId]);
  const before = stock.rows[0]?.on_hand ?? 0;
  const change = input.kind === "count" ? input.quantity - before : input.quantity;
  if (input.kind === "count" && input.quantity < 0) throw new ToolProblem("A count is the quantity on the shelf, so it can't be negative.");
  if (input.kind === "adjustment" && change === 0) throw new ToolProblem("An adjustment needs a quantity other than 0: positive adds stock, negative takes it away.");
  if (before + change < 0) {
    throw new ToolProblem(`That would leave ${before + change} of ${input.sku}, and stock can't go below zero. There are ${before} on hand; record a count instead if the shelf shows a different number.`);
  }
  if (change !== 0) {
    await db.query(
      `INSERT INTO stock_movements (org_id, product_id, quantity, kind, reason, created_by, dedupe_key) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [orgId, input.productId, change, input.kind, input.reason, input.actor, input.dedupeKey ?? null],
    );
  }
  return { sku: input.sku, kind: input.kind, change, on_hand_before: before, on_hand_after: before + change };
}
