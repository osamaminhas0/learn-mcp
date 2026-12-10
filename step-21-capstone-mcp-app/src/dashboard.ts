import { z } from "zod";
import { forTenant } from "./db";
import type { TenantContext } from "./tenant";

// The data behind two widgets: the reorder form (open_reorder_form) and the KPI
// dashboard (show_inventory_dashboard). Each is read in ONE read-only
// transaction, so the numbers on one screen agree with each other.

type Ctx = Pick<TenantContext, "orgId">;

/** Statuses of an order that is still coming: it counts as "on order". */
const OPEN = ["pending_approval", "approved", "sent"];

const money = (value: string | number) => Math.round(Number(value) * 100) / 100;

export const reorderFormSchema = z.object({
  products: z.array(
    z.object({
      sku: z.string(),
      name: z.string(),
      unit: z.string(),
      on_hand: z.number().int(),
      on_order: z.number().int().describe("Units on purchase orders that are not received or cancelled yet."),
      reorder_point: z.number().int(),
      suggested_qty: z.number().int().describe("reorder_qty if on hand plus on order is below the reorder point, else 0 (already covered)."),
      offers: z.array(z.object({ supplier: z.string(), email: z.string(), unit_price: z.number(), lead_time_days: z.number().int() })).describe("Cheapest first."),
    }),
  ),
});
export type ReorderForm = z.infer<typeof reorderFormSchema>;

/**
 * The products to reorder: the given SKUs, or every product below its reorder
 * point. Each with what is already on order, a suggested quantity and every
 * supplier that sells it, cheapest first. Saves nothing.
 */
export async function reorderForm(ctx: Ctx, skus?: string[]): Promise<ReorderForm> {
  return forTenant(
    ctx,
    async (db) => {
      const { rows } = await db.query<{ product_id: string; sku: string; name: string; unit: string; on_hand: number; on_order: number; reorder_point: number; reorder_qty: number }>(
        `SELECT s.product_id, s.sku, s.name, s.unit, s.on_hand, s.reorder_point, s.reorder_qty,
                coalesce((SELECT sum(l.quantity) FROM purchase_order_lines l
                            JOIN purchase_order_status st ON st.org_id = l.org_id AND st.po_id = l.po_id
                           WHERE l.org_id = s.org_id AND l.product_id = s.product_id AND st.status = ANY($3)), 0)::int AS on_order
           FROM stock_on_hand s
          WHERE s.org_id = $1 AND ($2::text[] IS NULL AND s.on_hand < s.reorder_point OR upper(s.sku) = ANY($2))
          ORDER BY s.on_hand::numeric / nullif(s.reorder_point, 0) NULLS LAST, s.sku
          LIMIT 50`,
        [ctx.orgId, skus?.length ? skus.map((s) => s.toUpperCase()) : null, OPEN],
      );
      const offers = await db.query<{ product_id: string; supplier: string; email: string; unit_price: string; lead_time_days: number }>(
        `SELECT DISTINCT ON (sp.product_id, sp.supplier_id) sp.product_id, su.name AS supplier, su.email, sp.unit_price, su.lead_time_days
           FROM supplier_prices sp JOIN suppliers su ON su.org_id = sp.org_id AND su.id = sp.supplier_id
          WHERE sp.org_id = $1 AND sp.product_id = ANY($2::bigint[])
          ORDER BY sp.product_id, sp.supplier_id, sp.valid_from DESC, sp.id DESC`,
        [ctx.orgId, rows.map((r) => r.product_id)],
      );
      return {
        products: rows.map((r) => ({
          sku: r.sku,
          name: r.name,
          unit: r.unit,
          on_hand: r.on_hand,
          on_order: r.on_order,
          reorder_point: r.reorder_point,
          suggested_qty: r.on_hand + r.on_order < r.reorder_point ? r.reorder_qty : 0,
          offers: offers.rows
            .filter((o) => o.product_id === r.product_id)
            .map((o) => ({ supplier: o.supplier, email: o.email, unit_price: money(o.unit_price), lead_time_days: o.lead_time_days }))
            .sort((a, b) => a.unit_price - b.unit_price || a.lead_time_days - b.lead_time_days),
        })),
      };
    },
    { readOnly: true },
  );
}

const poRowSchema = z.object({ ref: z.string(), supplier: z.string(), status: z.string(), total: z.number(), expected_by: z.string().nullable(), days_late: z.number().int() });

export const dashboardSchema = z.object({
  kpis: z.object({
    stock_value: z.number().describe("On hand x unit cost, over every product."),
    products: z.number().int(),
    low_stock: z.number().int().describe("Products below their reorder point."),
    open_orders: z.number().int().describe("POs pending approval, approved or sent."),
    open_order_value: z.number(),
    pending_approval: z.number().int(),
    late_deliveries: z.number().int(),
  }),
  low_stock: z.array(z.object({ sku: z.string(), name: z.string(), on_hand: z.number().int(), reorder_point: z.number().int(), on_order: z.number().int() })),
  waiting_approval: z.array(poRowSchema),
  late: z.array(poRowSchema),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

/** The manager's overview: stock value, what is low, what waits for approval, what is late. */
export async function inventoryDashboard(ctx: Ctx): Promise<Dashboard> {
  return forTenant(
    ctx,
    async (db) => {
      const stock = await db.query<{ stock_value: string; products: number; low_stock: number }>(
        `SELECT coalesce(sum(on_hand * unit_cost), 0) AS stock_value, count(*)::int AS products,
                count(*) FILTER (WHERE on_hand < reorder_point)::int AS low_stock
           FROM stock_on_hand WHERE org_id = $1`,
        [ctx.orgId],
      );
      const low = await db.query<{ sku: string; name: string; on_hand: number; reorder_point: number; on_order: number }>(
        `SELECT s.sku, s.name, s.on_hand, s.reorder_point,
                coalesce((SELECT sum(l.quantity) FROM purchase_order_lines l
                            JOIN purchase_order_status st ON st.org_id = l.org_id AND st.po_id = l.po_id
                           WHERE l.org_id = s.org_id AND l.product_id = s.product_id AND st.status = ANY($2)), 0)::int AS on_order
           FROM stock_on_hand s WHERE s.org_id = $1 AND s.on_hand < s.reorder_point
          ORDER BY s.on_hand::numeric / nullif(s.reorder_point, 0) NULLS LAST, s.sku LIMIT 10`,
        [ctx.orgId, OPEN],
      );
      const open = await db.query<{ ref: string; supplier: string; status: string; total: string; expected_by: Date | null; days_late: number }>(
        `SELECT o.ref, su.name AS supplier, st.status,
                (SELECT coalesce(sum(l.quantity * l.unit_price), 0) FROM purchase_order_lines l WHERE l.org_id = o.org_id AND l.po_id = o.id) AS total,
                ap.at + make_interval(days => su.lead_time_days) AS expected_by,
                greatest(0, floor(extract(epoch FROM now() - (ap.at + make_interval(days => su.lead_time_days))) / 86400))::int AS days_late
           FROM purchase_orders o
           JOIN suppliers su ON su.org_id = o.org_id AND su.id = o.supplier_id
           JOIN purchase_order_status st ON st.org_id = o.org_id AND st.po_id = o.id
           LEFT JOIN purchase_order_events ap ON ap.org_id = o.org_id AND ap.po_id = o.id AND ap.status = 'approved'
          WHERE o.org_id = $1 AND st.status = ANY($2)
          ORDER BY o.id DESC`,
        [ctx.orgId, OPEN],
      );
      const rows = open.rows.map((r) => ({
        ref: r.ref,
        supplier: r.supplier,
        status: r.status,
        total: money(r.total),
        expected_by: r.expected_by ? new Date(r.expected_by).toISOString() : null,
        // Only an approved or sent order can be late; a pending one has no due date yet.
        days_late: r.status === "pending_approval" || r.expected_by === null ? 0 : r.days_late,
      }));
      const isLate = (r: (typeof rows)[number]) => r.expected_by !== null && new Date(r.expected_by).getTime() < Date.now();
      const waiting = rows.filter((r) => r.status === "pending_approval");
      const late = rows.filter(isLate).sort((a, b) => b.days_late - a.days_late);
      const s = stock.rows[0];
      return {
        kpis: {
          stock_value: money(s.stock_value),
          products: s.products,
          low_stock: s.low_stock,
          open_orders: rows.length,
          open_order_value: money(rows.reduce((sum, r) => sum + r.total, 0)),
          pending_approval: waiting.length,
          late_deliveries: late.length,
        },
        low_stock: low.rows,
        waiting_approval: waiting.slice(0, 10),
        late: late.slice(0, 10),
      };
    },
    { readOnly: true },
  );
}
