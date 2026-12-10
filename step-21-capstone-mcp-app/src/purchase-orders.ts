import type { Client } from "pg";
import { z } from "zod";
import { forTenant, ToolProblem } from "./db";
import { lockKey } from "./inventory";
import type { TenantContext } from "./tenant";
import { untrusted } from "./untrusted";

// Purchase orders: what the company buys from its suppliers.
//
//   pending_approval -> approved -> sent -> received
//   pending_approval | approved | sent -> cancelled
//
// A status is never overwritten: each change is a new purchase_order_events row
// (the connector has no UPDATE right), and the current status is the newest row.
// Every change is decided under an advisory lock on the PO, so an approval and a
// cancellation arriving together can't both win; UNIQUE (org_id, po_id, status)
// is the last wall if a lock were ever skipped.

type Ctx = Pick<TenantContext, "orgId">;
type WriteCtx = Pick<TenantContext, "orgId" | "userId">;

export const PO_STATUSES = ["pending_approval", "approved", "sent", "received", "cancelled"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

/** A PO reference as the user sees it, e.g. PO-20261210-7KQ2ZD. */
export const poRefArg = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .pipe(z.string().regex(/^PO-[0-9]{8}-[A-Z0-9]{6}$/))
  .describe("The purchase order's reference, e.g. PO-20261210-7KQ2ZD.");

export const poLineSchema = z.object({ sku: z.string(), name: z.string(), quantity: z.number().int(), unit_price: z.number(), line_total: z.number() });

export const purchaseOrderSchema = z.object({
  ref: z.string(),
  status: z.enum(PO_STATUSES),
  supplier: z.object({ name: z.string(), email: z.string(), lead_time_days: z.number().int() }),
  note: z.string().nullable(),
  created_at: z.string(),
  lines: z.array(poLineSchema),
  total: z.number(),
  expected_by: z.string().nullable().describe("When the delivery is due: approval date + the supplier's lead time. Null until approved."),
  late: z.boolean().describe("true when an approved or sent order is past expected_by"),
  reminders_sent: z.number().int().describe("Reminders the server recorded about this late delivery."),
  history: z.array(z.object({ status: z.enum(PO_STATUSES), at: z.string(), by_service: z.boolean() })),
});
export type PurchaseOrder = z.infer<typeof purchaseOrderSchema>;

export const poSummarySchema = purchaseOrderSchema.pick({ ref: true, status: true, total: true, created_at: true, expected_by: true, late: true }).extend({
  supplier: z.string(),
  lines: z.number().int(),
});
export type PoSummary = z.infer<typeof poSummarySchema>;

const money = (value: string | number) => Math.round(Number(value) * 100) / 100;
const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());

/** The PO's id and current status, or a clear "not found" (another company's PO is not found either). */
async function findPo(db: Client, orgId: string, ref: string): Promise<{ id: string; status: PoStatus }> {
  const { rows } = await db.query<{ id: string; status: PoStatus }>(
    `SELECT o.id, s.status FROM purchase_orders o JOIN purchase_order_status s ON s.org_id = o.org_id AND s.po_id = o.id
      WHERE o.org_id = $1 AND o.ref = $2`,
    [orgId, ref],
  );
  if (!rows[0]) throw new ToolProblem(`There is no purchase order ${ref} in this company. Call list_purchase_orders to see them.`);
  return rows[0];
}

/** Reads one PO with its lines and history. */
async function readPo(db: Client, orgId: string, poId: string): Promise<PurchaseOrder> {
  const head = await db.query<{
    ref: string; note: string | null; created_at: Date; supplier: string; email: string; lead_time_days: number;
    status: PoStatus; expected_by: Date | null; late: boolean;
  }>(
    `SELECT o.ref, o.note, o.created_at, sp.name AS supplier, sp.email, sp.lead_time_days, st.status,
            ap.at + make_interval(days => sp.lead_time_days) AS expected_by,
            (st.status IN ('approved', 'sent') AND ap.at + make_interval(days => sp.lead_time_days) < now()) AS late
       FROM purchase_orders o
       JOIN suppliers sp ON sp.org_id = o.org_id AND sp.id = o.supplier_id
       JOIN purchase_order_status st ON st.org_id = o.org_id AND st.po_id = o.id
       LEFT JOIN purchase_order_events ap ON ap.org_id = o.org_id AND ap.po_id = o.id AND ap.status = 'approved'
      WHERE o.org_id = $1 AND o.id = $2`,
    [orgId, poId],
  );
  const h = head.rows[0];
  const lines = await db.query<{ sku: string; name: string; quantity: number; unit_price: string }>(
    `SELECT p.sku, p.name, l.quantity, l.unit_price FROM purchase_order_lines l
       JOIN products p ON p.org_id = l.org_id AND p.id = l.product_id
      WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY l.line_no`,
    [orgId, poId],
  );
  const history = await db.query<{ status: PoStatus; at: Date; actor: string }>(
    "SELECT status, at, actor FROM purchase_order_events WHERE org_id = $1 AND po_id = $2 ORDER BY id",
    [orgId, poId],
  );
  const reminders = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM po_reminders WHERE org_id = $1 AND po_id = $2", [orgId, poId]);
  const poLines = lines.rows.map((l) => ({ sku: l.sku, name: l.name, quantity: l.quantity, unit_price: money(l.unit_price), line_total: money(l.quantity * Number(l.unit_price)) }));
  // Only approved and sent orders can be late or have a due date that still matters.
  const open = h.status === "approved" || h.status === "sent";
  return {
    ref: h.ref,
    status: h.status,
    supplier: { name: h.supplier, email: h.email, lead_time_days: h.lead_time_days },
    note: h.note,
    created_at: iso(h.created_at)!,
    lines: poLines,
    total: money(poLines.reduce((sum, l) => sum + l.line_total, 0)),
    expected_by: open || h.status === "received" ? iso(h.expected_by) : null,
    late: open && h.late === true,
    reminders_sent: reminders.rows[0].n,
    // Who made each change is in the audit log; here we only say whether it was the server's own Workflow.
    history: history.rows.map((e) => ({ status: e.status, at: iso(e.at)!, by_service: e.actor.startsWith("service:") })),
  };
}

/** A reference fixed by what is being ordered, so a retried call finds its own PO. */
async function referenceFor(parts: unknown[], today: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts))));
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I, so it reads aloud
  const code = [...digest.slice(0, 6)].map((b) => alphabet[b % alphabet.length]).join("");
  return `PO-${today}-${code}`;
}

/** The caller's company's supplier with this name or email (refuses an ambiguous name). */
export async function findSupplier(db: Client, orgId: string, nameOrEmail: string): Promise<{ id: string; name: string }> {
  const { rows } = await db.query<{ id: string; name: string }>(
    "SELECT id, name FROM suppliers WHERE org_id = $1 AND (lower(email) = lower($2) OR lower(name) = lower($2))",
    [orgId, nameOrEmail.trim()],
  );
  if (rows.length === 0) throw new ToolProblem(`There is no supplier "${nameOrEmail}". Call list_suppliers and use a supplier's name or email.`);
  if (rows.length > 1) throw new ToolProblem(`More than one supplier is called "${nameOrEmail}". Use the supplier's email instead.`);
  return rows[0];
}

/**
 * Creates a PO in pending_approval, at each product's current price from that
 * supplier. Idempotent: the same person ordering the same lines from the same
 * supplier on the same day gets the PO they already made (already_created),
 * unless that one was cancelled or has already been received.
 */
export async function createPurchaseOrder(
  ctx: WriteCtx,
  input: { supplier: string; lines: { sku: string; quantity: number }[]; note?: string },
): Promise<{ po: PurchaseOrder; already_created: boolean }> {
  return forTenant(ctx, async (db) => {
    const supplier = await findSupplier(db, ctx.orgId, input.supplier);
    const supplierId = supplier.id;

    const priced: { productId: string; sku: string; quantity: number; price: string }[] = [];
    for (const line of input.lines) {
      const { rows } = await db.query<{ product_id: string; unit_price: string | null }>(
        `SELECT p.id AS product_id,
                (SELECT sp.unit_price FROM supplier_prices sp WHERE sp.org_id = p.org_id AND sp.product_id = p.id AND sp.supplier_id = $3
                  ORDER BY sp.valid_from DESC, sp.id DESC LIMIT 1) AS unit_price
           FROM products p WHERE p.org_id = $1 AND p.sku = $2`,
        [ctx.orgId, line.sku, supplierId],
      );
      if (!rows[0]) throw new ToolProblem(`There is no product with SKU "${line.sku}". Call show_stock to see the SKUs. Nothing was created.`);
      if (rows[0].unit_price === null) {
        throw new ToolProblem(`${untrusted(supplier.name)} has no price for ${line.sku}. Call list_suppliers to see who sells it, and order it from them. Nothing was created.`);
      }
      priced.push({ productId: rows[0].product_id, sku: line.sku, quantity: line.quantity, price: rows[0].unit_price });
    }

    const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const what = [ctx.userId, supplierId, [...priced].map((l) => [l.sku, l.quantity]).sort(), input.note ?? ""];
    // A closed PO (cancelled, or already received) keeps its reference, so ordering
    // the same again picks the next one: only a still-open order is "the same order".
    for (let attempt = 0; attempt < 10; attempt++) {
      const ref = await referenceFor([...what, attempt], today);
      await lockKey(db, `po-ref:${ctx.orgId}:${ref}`);
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO purchase_orders (org_id, ref, supplier_id, created_by, note) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, ref) DO NOTHING RETURNING id`,
        [ctx.orgId, ref, supplierId, ctx.userId, input.note ?? null],
      );
      if (!inserted.rows[0]) {
        const existing = await findPo(db, ctx.orgId, ref);
        if (existing.status === "cancelled" || existing.status === "received") continue;
        return { po: await readPo(db, ctx.orgId, existing.id), already_created: true };
      }
      const poId = inserted.rows[0].id;
      for (const [i, l] of priced.entries()) {
        await db.query(
          "INSERT INTO purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5, $6)",
          [ctx.orgId, poId, i + 1, l.productId, l.quantity, l.price],
        );
      }
      await db.query("INSERT INTO purchase_order_events (org_id, po_id, status, actor) VALUES ($1, $2, 'pending_approval', $3)", [ctx.orgId, poId, ctx.userId]);
      return { po: await readPo(db, ctx.orgId, poId), already_created: false };
    }
    throw new ToolProblem("This exact order was already made and closed too many times today. Change a quantity or the note, or try again tomorrow.");
  });
}

export async function getPurchaseOrder(ctx: Ctx, ref: string): Promise<PurchaseOrder> {
  return forTenant(ctx, async (db) => readPo(db, ctx.orgId, (await findPo(db, ctx.orgId, ref)).id), { readOnly: true });
}

/** POs newest first, optionally of one status. `cursor` is the next_cursor of the previous page. */
export async function listPurchaseOrders(
  ctx: Ctx,
  options: { status?: PoStatus; limit: number; cursor?: string },
): Promise<{ orders: PoSummary[]; next_cursor: string | null }> {
  const before = options.cursor ? Number(options.cursor) : null;
  if (options.cursor && (!Number.isSafeInteger(before) || before! <= 0)) throw new ToolProblem("That cursor is not valid. Call list_purchase_orders again without a cursor.");
  return forTenant(
    ctx,
    async (db) => {
      const { rows } = await db.query<{
        id: string; ref: string; status: PoStatus; supplier: string; created_at: Date; lines: number; total: string;
        expected_by: Date | null; late: boolean;
      }>(
        `SELECT o.id, o.ref, st.status, sp.name AS supplier, o.created_at,
                (SELECT count(*)::int FROM purchase_order_lines l WHERE l.org_id = o.org_id AND l.po_id = o.id) AS lines,
                (SELECT coalesce(sum(l.quantity * l.unit_price), 0) FROM purchase_order_lines l WHERE l.org_id = o.org_id AND l.po_id = o.id) AS total,
                ap.at + make_interval(days => sp.lead_time_days) AS expected_by,
                (st.status IN ('approved', 'sent') AND ap.at + make_interval(days => sp.lead_time_days) < now()) AS late
           FROM purchase_orders o
           JOIN suppliers sp ON sp.org_id = o.org_id AND sp.id = o.supplier_id
           JOIN purchase_order_status st ON st.org_id = o.org_id AND st.po_id = o.id
           LEFT JOIN purchase_order_events ap ON ap.org_id = o.org_id AND ap.po_id = o.id AND ap.status = 'approved'
          WHERE o.org_id = $1 AND ($2::text IS NULL OR st.status = $2) AND ($3::bigint IS NULL OR o.id < $3)
          ORDER BY o.id DESC
          LIMIT $4`,
        [ctx.orgId, options.status ?? null, before, options.limit + 1],
      );
      const page = rows.slice(0, options.limit);
      return {
        orders: page.map((r) => ({
          ref: r.ref,
          status: r.status,
          supplier: r.supplier,
          created_at: iso(r.created_at)!,
          lines: r.lines,
          total: money(r.total),
          expected_by: r.status === "pending_approval" || r.status === "cancelled" ? null : iso(r.expected_by),
          late: r.late === true,
        })),
        next_cursor: rows.length > options.limit ? page[page.length - 1].id : null,
      };
    },
    { readOnly: true },
  );
}

/**
 * Moves a PO to `to`, if its current status is one of `from`. Decided under a
 * lock on the PO, so two changes at once are taken one after the other. Asking
 * for the status it already has changes nothing (changed: false), so a retry is safe.
 * `beforeEvent` runs inside the same transaction, after the check (a delivery's stock).
 */
async function transition(
  ctx: WriteCtx,
  ref: string,
  to: PoStatus,
  from: readonly PoStatus[],
  options: {
    actor?: string;
    note?: string;
    beforeEvent?: (db: Client, poId: string) => Promise<void>;
    /** A clearer refusal for a status the generic message would explain badly. */
    refuse?: Partial<Record<PoStatus, string>>;
  } = {},
): Promise<{ po: PurchaseOrder; changed: boolean }> {
  return forTenant(ctx, async (db) => {
    const found = await findPo(db, ctx.orgId, ref);
    await lockKey(db, `po:${ctx.orgId}:${found.id}`);
    // Read the status again under the lock: another change may have just finished.
    const { status } = await findPo(db, ctx.orgId, ref);
    if (status === to) return { po: await readPo(db, ctx.orgId, found.id), changed: false };
    // Already past `to` (approving an order that was approved and then sent): nothing to do.
    if (status !== "cancelled") {
      const reached = await db.query("SELECT 1 FROM purchase_order_events WHERE org_id = $1 AND po_id = $2 AND status = $3", [ctx.orgId, found.id, to]);
      if (reached.rows.length) return { po: await readPo(db, ctx.orgId, found.id), changed: false };
    }
    if (!from.includes(status)) {
      const reason = options.refuse?.[status];
      if (reason) throw new ToolProblem(`${ref} ${reason} Nothing was changed.`);
      const allowed = from.map((s) => s.replace("_", " ")).join(" or ");
      throw new ToolProblem(`${ref} is ${status.replace("_", " ")}, so it can't become ${to.replace("_", " ")}: only a ${allowed} order can. Nothing was changed.`);
    }
    await options.beforeEvent?.(db, found.id);
    await db.query("INSERT INTO purchase_order_events (org_id, po_id, status, actor, note) VALUES ($1, $2, $3, $4, $5)", [
      ctx.orgId, found.id, to, options.actor ?? ctx.userId, options.note ?? null,
    ]);
    return { po: await readPo(db, ctx.orgId, found.id), changed: true };
  });
}

export const approvePurchaseOrder = (ctx: WriteCtx, ref: string) => transition(ctx, ref, "approved", ["pending_approval"]);

export const cancelPurchaseOrder = (ctx: WriteCtx, ref: string, reason?: string) =>
  transition(ctx, ref, "cancelled", ["pending_approval", "approved", "sent"], { note: reason });

// ---------------------------------------------------------------------------
// What the PO approval Workflow (src/po-workflow.ts) does. It runs with no
// person behind it, so it acts as the service identity below, and each function
// re-reads the PO's status in Neon: an event or a saved step result may be stale.

export const PO_SERVICE = "service:po-workflow";

/** The PO's current status and its supplier's delivery days. */
export async function poState(ctx: Ctx, ref: string): Promise<{ status: PoStatus; lead_time_days: number }> {
  return forTenant(
    ctx,
    async (db) => {
      const { rows } = await db.query<{ status: PoStatus; lead_time_days: number }>(
        `SELECT st.status, su.lead_time_days FROM purchase_orders o
           JOIN purchase_order_status st ON st.org_id = o.org_id AND st.po_id = o.id
           JOIN suppliers su ON su.org_id = o.org_id AND su.id = o.supplier_id
          WHERE o.org_id = $1 AND o.ref = $2`,
        [ctx.orgId, ref],
      );
      if (!rows[0]) throw new ToolProblem(`There is no purchase order ${ref} in this company.`);
      return rows[0];
    },
    { readOnly: true },
  );
}

/**
 * Hands an approved PO to the supplier: the supplier_outbox row (the record a
 * client's mail system would send; no email leaves this server) and the "sent"
 * status, in one transaction under the PO's lock. A PO that is no longer
 * approved (cancelled or already delivered meanwhile) is left as it is.
 */
export async function sendToSupplier(ctx: Ctx, ref: string): Promise<{ sent: boolean; status: PoStatus }> {
  try {
    const result = await transition({ orgId: ctx.orgId, userId: PO_SERVICE }, ref, "sent", ["approved"], {
      beforeEvent: async (db, poId) => {
        const po = await readPo(db, ctx.orgId, poId);
        const body = [`Purchase order ${po.ref}`, ...po.lines.map((l) => `${l.quantity} x ${l.sku} ${l.name} at ${l.unit_price}`), `Total ${po.total}`, po.note ? `Note: ${po.note}` : ""]
          .filter(Boolean)
          .join("\n");
        await db.query(
          `INSERT INTO supplier_outbox (org_id, po_id, supplier_email, subject, body) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (org_id, po_id) DO NOTHING`,
          [ctx.orgId, poId, po.supplier.email, `Purchase order ${po.ref}`, body],
        );
      },
    });
    return { sent: result.changed || result.po.status === "sent", status: result.po.status };
  } catch (error) {
    if (!(error instanceof ToolProblem)) throw error;
    return { sent: false, status: (await poState(ctx, ref)).status };
  }
}

/** Cancels a PO the Workflow must not send, with the reason in its history. */
export async function cancelByService(ctx: Ctx, ref: string, reason: string): Promise<PoStatus> {
  try {
    return (await transition({ orgId: ctx.orgId, userId: PO_SERVICE }, ref, "cancelled", ["pending_approval", "approved", "sent"], { note: reason })).po.status;
  } catch (error) {
    if (!(error instanceof ToolProblem)) throw error;
    return (await poState(ctx, ref)).status;
  }
}

/**
 * Records reminder number `n` for a late delivery, if the PO is still open.
 * The (org, po, reminder_no) key makes a retried step record it once.
 */
export async function recordReminder(ctx: Ctx, ref: string, n: number): Promise<{ recorded: boolean; status: PoStatus }> {
  return forTenant(ctx, async (db) => {
    const found = await findPo(db, ctx.orgId, ref);
    if (found.status !== "approved" && found.status !== "sent") return { recorded: false, status: found.status };
    await db.query("INSERT INTO po_reminders (org_id, po_id, reminder_no) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [ctx.orgId, found.id, n]);
    return { recorded: true, status: found.status };
  });
}

/**
 * Records a delivery: every line in full, as receipt movements, then "received".
 * Only a SENT order can be delivered: an approved order is still in its cool-off
 * and the supplier has not been told, so goods "received" for it would be goods
 * nobody ordered (found in the step 21 screenshots, 2026-12-10). Each line's movement has the dedupe key receipt:<po>:<line>, so even a retry
 * that got past the status check could not add the stock twice.
 */
export const confirmDelivery = (ctx: WriteCtx, ref: string) =>
  transition(ctx, ref, "received", ["sent"], {
    refuse: {
      approved:
        "is approved but not sent to the supplier yet (it goes about a minute after approval), so its delivery can't be recorded yet. Check the order again in a minute.",
    },
    beforeEvent: async (db, poId) => {
      await db.query(
        `INSERT INTO stock_movements (org_id, product_id, quantity, kind, reason, po_id, dedupe_key, created_by)
         SELECT l.org_id, l.product_id, l.quantity, 'receipt', 'delivery of ' || o.ref, l.po_id, 'receipt:' || l.po_id || ':' || l.line_no, $3
           FROM purchase_order_lines l JOIN purchase_orders o ON o.org_id = l.org_id AND o.id = l.po_id
          WHERE l.org_id = $1 AND l.po_id = $2
         ON CONFLICT (org_id, dedupe_key) DO NOTHING`,
        [ctx.orgId, poId, ctx.userId],
      );
    },
  });

/** The PO in a few lines of text for the model. People's text is marked as data. */
export function describePo(po: PurchaseOrder): string {
  const lines = po.lines.map((l) => `- ${l.quantity} x ${l.sku} ${untrusted(l.name)} at ${l.unit_price} = ${l.line_total}`).join("\n");
  const due = po.expected_by ? `, due ${po.expected_by.slice(0, 10)}${po.late ? " (LATE)" : ""}` : "";
  const note = po.note ? `\nNote: ${untrusted(po.note)}` : "";
  return `${po.ref} to ${untrusted(po.supplier.name)}: ${po.status.replace("_", " ")}${due}. Total ${po.total}.\n${lines}${note}`;
}
