import { beforeAll, describe, expect, it, vi } from "vitest";
import { sendToSupplier } from "../src/purchase-orders";
import { loadFixture, sqlAs } from "./db";
import { callTool, callToolOnce, connect, db, uniqueEmail, type Connection } from "./helpers";

// Stock, suppliers and purchase orders, called over MCP as a real client would,
// against the fixture in test/db.ts:
//   RICE-5KG 7 on hand (point 10, LOW), TEA-500 60 (point 20), OIL-1L 12 (point 15, LOW)
//   Karachi Grains sells rice at 1150 and oil at 580; Lahore Tea House sells tea at 430.

vi.setConfig({ testTimeout: 60_000 });

let manager: Connection;
let staff: Connection;
/** A second staff member who makes the PO fixtures, so no one hits the 20-writes-a-minute limit. */
let buyer: Connection;

beforeAll(async () => {
  manager = await connect({ email: uniqueEmail("inv-manager"), name: "Inventory Manager", signUp: true });
  await loadFixture(manager.orgId);
  const own = await connect({ email: uniqueEmail("inv-staff"), name: "Inventory Staff", signUp: true });
  await db()
    .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), manager.orgId, own.userId, new Date().toISOString())
    .run();
  staff = await connect({ email: own.email, browser: own.browser, pickOrgId: manager.orgId });
  const second = await connect({ email: uniqueEmail("inv-buyer"), name: "Inventory Buyer", signUp: true });
  await db()
    .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), manager.orgId, second.userId, new Date().toISOString())
    .run();
  buyer = await connect({ email: second.email, browser: second.browser, pickOrgId: manager.orgId });
});

const onHand = async (sku: string) =>
  (await sqlAs<{ on_hand: number }>("owner", manager.orgId, "SELECT on_hand FROM stock_on_hand WHERE org_id = $1 AND sku = $2", [manager.orgId, sku]))[0].on_hand;

const text = (reply: { result?: { content?: { text?: string }[] } }) => (reply.result?.content ?? []).map((c) => c.text ?? "").join("\n");

/** A fresh PO from the buyer (another staff member): rice from Karachi Grains. */
async function newPo(rice: number, note?: string): Promise<string> {
  const reply = await callTool(buyer.token, "create_purchase_order", { supplier: "Karachi Grains", lines: [{ sku: "RICE-5KG", quantity: rice }], note });
  expect(reply.result.isError, text(reply)).toBeFalsy();
  return reply.result.structuredContent.po.ref;
}

/** What the PO Workflow does after its cool-off (a minute in production, an hour in tests): send it. */
const sendNow = (ref: string) => sendToSupplier({ orgId: manager.orgId }, ref);

describe("show_stock and list_suppliers", () => {
  it("shows every product, low ones first, with on_hand from the movements", async () => {
    const reply = await callTool(staff.token, "show_stock", {});
    const products = reply.result.structuredContent.products as { sku: string; on_hand: number; low: boolean }[];
    expect(products.map((p) => [p.sku, p.on_hand, p.low])).toEqual([
      ["RICE-5KG", 7, true],
      ["OIL-1L", 12, true],
      ["TEA-500", 60, false],
    ]);
    expect(reply.result.structuredContent.total).toBe(3);
  });

  it("filters by low_only and by search, and a % in the search is just text", async () => {
    const low = await callTool(staff.token, "show_stock", { low_only: true });
    expect(low.result.structuredContent.products.map((p: { sku: string }) => p.sku)).toEqual(["RICE-5KG", "OIL-1L"]);
    const tea = await callTool(staff.token, "show_stock", { search: "tea" });
    expect(tea.result.structuredContent.products.map((p: { sku: string }) => p.sku)).toEqual(["TEA-500"]);
    const wildcard = await callTool(staff.token, "show_stock", { search: "%" });
    expect(wildcard.result.structuredContent.products).toEqual([]);
  });

  it("says when more products match than the limit shows", async () => {
    const reply = await callTool(staff.token, "show_stock", { limit: 1 });
    expect(reply.result.structuredContent.total).toBe(3);
    expect(text(reply)).toMatch(/2 more not shown/);
  });

  it("lists suppliers with what each sells at its current price", async () => {
    const reply = await callTool(staff.token, "list_suppliers", {});
    expect(reply.result.structuredContent.suppliers).toEqual([
      {
        name: "Karachi Grains",
        email: "orders@karachi-grains.example",
        lead_time_days: 3,
        products: [
          { sku: "OIL-1L", name: "Cooking oil 1 L", unit_price: 580 },
          { sku: "RICE-5KG", name: "Basmati rice 5 kg", unit_price: 1150 },
        ],
      },
      { name: "Lahore Tea House", email: "sales@lahore-tea.example", lead_time_days: 5, products: [{ sku: "TEA-500", name: "Black tea 500 g", unit_price: 430 }] },
    ]);
  });

  it("a newer price replaces the old one", async () => {
    await sqlAs(
      "owner",
      manager.orgId,
      `INSERT INTO supplier_prices (org_id, supplier_id, product_id, unit_price, valid_from)
       SELECT $1, s.id, p.id, 440, now() FROM suppliers s, products p WHERE s.org_id = $1 AND p.org_id = $1 AND s.name = 'Lahore Tea House' AND p.sku = 'TEA-500'`,
      [manager.orgId],
    );
    const reply = await callTool(staff.token, "list_suppliers", {});
    const tea = reply.result.structuredContent.suppliers.find((s: { name: string }) => s.name === "Lahore Tea House");
    expect(tea.products).toEqual([{ sku: "TEA-500", name: "Black tea 500 g", unit_price: 440 }]);
  });
});

describe("record_stock_movement", () => {
  it("a count records the difference, and a matching count records nothing", async () => {
    const count = await callTool(staff.token, "record_stock_movement", { sku: "TEA-500", kind: "count", quantity: 58, reason: "monthly count" });
    expect(count.result.structuredContent).toEqual({ sku: "TEA-500", kind: "count", change: -2, on_hand_before: 60, on_hand_after: 58 });
    const rows = async () => (await sqlAs<{ n: number }>("owner", manager.orgId, "SELECT count(*)::int AS n FROM stock_movements WHERE org_id = $1", [manager.orgId]))[0].n;
    const before = await rows();
    const same = await callTool(staff.token, "record_stock_movement", { sku: "TEA-500", kind: "count", quantity: 58, reason: "recount" });
    expect(same.result.structuredContent.change).toBe(0);
    expect(text(same)).toMatch(/Nothing was recorded/);
    expect(await rows()).toBe(before);
  });

  it("an adjustment adds or takes away, and who made it is recorded", async () => {
    const broken = await callTool(staff.token, "record_stock_movement", { sku: "OIL-1L", kind: "adjustment", quantity: -2, reason: "two bottles broken" });
    expect(broken.result.structuredContent).toMatchObject({ change: -2, on_hand_after: 10 });
    const row = await sqlAs<{ created_by: string; reason: string }>(
      "owner",
      manager.orgId,
      "SELECT created_by, reason FROM stock_movements WHERE org_id = $1 ORDER BY id DESC LIMIT 1",
      [manager.orgId],
    );
    expect(row[0]).toEqual({ created_by: staff.userId, reason: "two bottles broken" });
    await callTool(staff.token, "record_stock_movement", { sku: "OIL-1L", kind: "adjustment", quantity: 2, reason: "found them" });
    expect(await onHand("OIL-1L")).toBe(12);
  });

  it("refuses to take stock below zero, an adjustment of 0, a negative count and an unknown SKU", async () => {
    for (const args of [
      { sku: "RICE-5KG", kind: "adjustment", quantity: -8, reason: "too many" },
      { sku: "RICE-5KG", kind: "adjustment", quantity: 0, reason: "nothing" },
      { sku: "RICE-5KG", kind: "count", quantity: -1, reason: "minus" },
      { sku: "NOPE-1", kind: "count", quantity: 1, reason: "unknown" },
    ]) {
      const reply = await callTool(staff.token, "record_stock_movement", args);
      expect(reply.result.isError, JSON.stringify(args)).toBe(true);
    }
    expect(await onHand("RICE-5KG")).toBe(7);
  });

  it("two counts at once are taken one after the other, so the stock ends at the count", async () => {
    const counts = await Promise.all([
      callTool(staff.token, "record_stock_movement", { sku: "TEA-500", kind: "count", quantity: 50, reason: "count A" }, 1),
      callTool(manager.token, "record_stock_movement", { sku: "TEA-500", kind: "count", quantity: 50, reason: "count B" }, 2),
    ]);
    expect(counts.map((c) => c.result.structuredContent.change).sort()).toEqual([-8, 0]);
    expect(await onHand("TEA-500")).toBe(50);
  });
});

describe("purchase orders", () => {
  it("staff create a PO at the supplier's prices, waiting for approval", async () => {
    const reply = await callTool(staff.token, "create_purchase_order", {
      supplier: "orders@karachi-grains.example",
      lines: [
        { sku: "RICE-5KG", quantity: 40 },
        { sku: "OIL-1L", quantity: 30 },
      ],
      note: "Before Eid, please",
    });
    const po = reply.result.structuredContent.po;
    expect(po).toMatchObject({
      status: "pending_approval",
      supplier: { name: "Karachi Grains", email: "orders@karachi-grains.example", lead_time_days: 3 },
      total: 63400,
      expected_by: null,
      late: false,
      note: "Before Eid, please",
    });
    expect(po.ref).toMatch(/^PO-\d{8}-[A-Z0-9]{6}$/);
    expect(po.lines).toEqual([
      { sku: "RICE-5KG", name: "Basmati rice 5 kg", quantity: 40, unit_price: 1150, line_total: 46000 },
      { sku: "OIL-1L", name: "Cooking oil 1 L", quantity: 30, unit_price: 580, line_total: 17400 },
    ]);
    expect(po.history.map((h: { status: string }) => h.status)).toEqual(["pending_approval"]);
    // The note is a person's text: marked as data.
    expect(text(reply)).toContain("⟦Before Eid, please⟧");
  });

  it("the same order again on the same day returns the first one, not a second PO", async () => {
    const args = { supplier: "Karachi Grains", lines: [{ sku: "OIL-1L", quantity: 9 }] };
    const first = await callTool(staff.token, "create_purchase_order", args);
    const again = await callTool(staff.token, "create_purchase_order", { ...args, supplier: "karachi grains" });
    expect(again.result.structuredContent.already_created).toBe(true);
    expect(again.result.structuredContent.po.ref).toBe(first.result.structuredContent.po.ref);
    const n = await sqlAs<{ n: number }>("owner", manager.orgId, "SELECT count(*)::int AS n FROM purchase_orders WHERE org_id = $1 AND ref = $2", [
      manager.orgId,
      first.result.structuredContent.po.ref,
    ]);
    expect(n[0].n).toBe(1);
  });

  it("the same order again after the first was received is a new PO, not the delivered one", async () => {
    const args = { supplier: "Karachi Grains", lines: [{ sku: "OIL-1L", quantity: 11 }] };
    const first = await callTool(staff.token, "create_purchase_order", args);
    const ref = first.result.structuredContent.po.ref;
    // The first order went all the way: approved, sent and delivered.
    await sqlAs(
      "owner",
      manager.orgId,
      `INSERT INTO purchase_order_events (org_id, po_id, status, actor)
       SELECT org_id, id, s, 'test' FROM purchase_orders, unnest(ARRAY['approved', 'sent', 'received']) AS s WHERE org_id = $1 AND ref = $2`,
      [manager.orgId, ref],
    );
    const again = await callTool(staff.token, "create_purchase_order", args);
    expect(again.result.structuredContent.already_created).toBe(false);
    expect(again.result.structuredContent.po.ref).not.toBe(ref);
    expect(again.result.structuredContent.po.status).toBe("pending_approval");
  });

  it("refuses a product the supplier doesn't sell, an unknown supplier and a repeated SKU, creating nothing", async () => {
    const count = async () => (await sqlAs<{ n: number }>("owner", manager.orgId, "SELECT count(*)::int AS n FROM purchase_orders WHERE org_id = $1", [manager.orgId]))[0].n;
    const before = await count();
    const tea = await callTool(staff.token, "create_purchase_order", { supplier: "Karachi Grains", lines: [{ sku: "RICE-5KG", quantity: 1 }, { sku: "TEA-500", quantity: 1 }] });
    expect(text(tea)).toMatch(/has no price for TEA-500.*list_suppliers/);
    const nobody = await callTool(staff.token, "create_purchase_order", { supplier: "Nobody Ltd", lines: [{ sku: "RICE-5KG", quantity: 1 }] });
    expect(text(nobody)).toMatch(/no supplier/);
    const twice = await callToolOnce(staff.token, "create_purchase_order", { supplier: "Karachi Grains", lines: [{ sku: "RICE-5KG", quantity: 1 }, { sku: "rice-5kg", quantity: 2 }] });
    expect(twice.error ?? twice.result.isError).toBeTruthy();
    expect(await count()).toBe(before);
  });

  it("staff can't approve, cancel or confirm a delivery (403); the role comes from the database", async () => {
    const ref = await newPo(11);
    for (const tool of ["approve_purchase_order", "cancel_purchase_order", "confirm_delivery"]) {
      const reply = await callToolOnce(staff.token, tool, { ref });
      expect(text(reply), tool).toMatch(/^Forbidden \(403\)/);
    }
    expect((await callTool(staff.token, "get_purchase_order", { ref })).result.structuredContent.status).toBe("pending_approval");
  });

  it("a manager approves: the due date is the approval plus the supplier's lead time; approving again changes nothing", async () => {
    const ref = await newPo(12);
    const approved = await callTool(manager.token, "approve_purchase_order", { ref: ref.toLowerCase() });
    expect(approved.result.structuredContent.changed).toBe(true);
    const po = approved.result.structuredContent.po;
    expect(po.status).toBe("approved");
    const approvedAt = new Date(po.history[1].at).getTime();
    expect(new Date(po.expected_by).getTime() - approvedAt).toBe(3 * 24 * 3600 * 1000);
    const again = await callTool(manager.token, "approve_purchase_order", { ref });
    expect(again.result.structuredContent.changed).toBe(false);
    expect(text(again)).toMatch(/already approved/);
  });

  it("confirm_delivery adds every line to the stock once, even when confirmed twice at the same time", async () => {
    const ref = await newPo(40);
    await callTool(manager.token, "approve_purchase_order", { ref });
    await sendNow(ref);
    const before = await onHand("RICE-5KG");
    const both = await Promise.all([callTool(manager.token, "confirm_delivery", { ref }, 1), callTool(manager.token, "confirm_delivery", { ref }, 2)]);
    expect(both.map((b) => b.result.structuredContent.changed).sort()).toEqual([false, true]);
    expect(await onHand("RICE-5KG")).toBe(before + 40);
    expect(both[0].result.structuredContent.po.status).toBe("received");
    const receipts = await sqlAs<{ kind: string; dedupe_key: string }>(
      "owner",
      manager.orgId,
      "SELECT m.kind, m.dedupe_key FROM stock_movements m JOIN purchase_orders o ON o.org_id = m.org_id AND o.id = m.po_id WHERE m.org_id = $1 AND o.ref = $2",
      [manager.orgId, ref],
    );
    expect(receipts).toHaveLength(1);
    expect(receipts[0].kind).toBe("receipt");
  });

  it("a delivery can't be confirmed before approval, and a received PO can't be cancelled", async () => {
    const ref = await newPo(13);
    expect(text(await callTool(manager.token, "confirm_delivery", { ref }))).toMatch(/is pending approval, so it can't become received/);
    await callTool(manager.token, "approve_purchase_order", { ref });
    await sendNow(ref);
    await callTool(manager.token, "confirm_delivery", { ref });
    const cancel = await callTool(manager.token, "cancel_purchase_order", { ref });
    expect(text(cancel)).toMatch(/is received, so it can't become cancelled/);
  });

  it("an approved order that isn't sent yet can't be delivered: the stock is unchanged and the reason says to wait", async () => {
    const ref = await newPo(16);
    await callTool(manager.token, "approve_purchase_order", { ref });
    const before = await onHand("RICE-5KG");
    const early = await callTool(manager.token, "confirm_delivery", { ref });
    expect(early.result.isError).toBe(true);
    expect(text(early)).toMatch(/approved but not sent to the supplier yet/);
    expect(await onHand("RICE-5KG")).toBe(before);
    expect((await callTool(staff.token, "get_purchase_order", { ref })).result.structuredContent.status).toBe("approved");
    // Once the Workflow has sent it, the same call records the delivery.
    expect((await sendNow(ref)).sent).toBe(true);
    const delivered = await callTool(manager.token, "confirm_delivery", { ref });
    expect(delivered.result.structuredContent.po.history.map((h: { status: string }) => h.status)).toEqual(["pending_approval", "approved", "sent", "received"]);
    expect(await onHand("RICE-5KG")).toBe(before + 16);
  });

  it("cancel asks first, then cancels with the reason; the same order can be made again with a new reference", async () => {
    const ref = await newPo(14);
    const first = await callToolOnce(manager.token, "cancel_purchase_order", { ref, reason: "supplier closed for Eid" });
    expect(first.result.structuredContent.confirmation_required).toBe(true);
    expect((await callTool(staff.token, "get_purchase_order", { ref })).result.structuredContent.status).toBe("pending_approval");
    const done = await callTool(manager.token, "cancel_purchase_order", { ref, reason: "supplier closed for Eid" });
    expect(done.result.structuredContent.po.status).toBe("cancelled");
    const note = await sqlAs<{ note: string }>(
      "owner",
      manager.orgId,
      "SELECT e.note FROM purchase_order_events e JOIN purchase_orders o ON o.org_id = e.org_id AND o.id = e.po_id WHERE e.org_id = $1 AND o.ref = $2 AND e.status = 'cancelled'",
      [manager.orgId, ref],
    );
    expect(note[0].note).toBe("supplier closed for Eid");
    // The cancelled PO keeps its reference; ordering the same again makes a new one.
    const remade = await newPo(14);
    expect(remade).not.toBe(ref);
    expect(text(await callTool(manager.token, "confirm_delivery", { ref }))).toMatch(/is cancelled/);
  });

  it("list_purchase_orders filters by status and pages with next_cursor", async () => {
    const pending = await callTool(staff.token, "list_purchase_orders", { status: "pending_approval" });
    expect(pending.result.structuredContent.orders.length).toBeGreaterThanOrEqual(2);
    for (const o of pending.result.structuredContent.orders) expect(o.status).toBe("pending_approval");

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = await callTool(staff.token, "list_purchase_orders", { limit: 2, ...(cursor ? { cursor } : {}) });
      seen.push(...page.result.structuredContent.orders.map((o: { ref: string }) => o.ref));
      cursor = page.result.structuredContent.next_cursor ?? undefined;
      if (!cursor) break;
    }
    const all = await sqlAs<{ n: number }>("owner", manager.orgId, "SELECT count(*)::int AS n FROM purchase_orders WHERE org_id = $1", [manager.orgId]);
    expect(seen).toHaveLength(all[0].n);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("an approved order past its due date is shown as late", async () => {
    const ref = await newPo(15);
    await callTool(manager.token, "approve_purchase_order", { ref });
    // Back-date the approval as the owner (the connector can't), as if it were 5 days ago.
    await sqlAs(
      "owner",
      manager.orgId,
      `UPDATE purchase_order_events e SET at = now() - interval '5 days' FROM purchase_orders o
        WHERE o.org_id = e.org_id AND o.id = e.po_id AND e.org_id = $1 AND o.ref = $2 AND e.status = 'approved'`,
      [manager.orgId, ref],
    );
    const po = (await callTool(staff.token, "get_purchase_order", { ref })).result.structuredContent;
    expect(po.late).toBe(true);
    const listed = (await callTool(staff.token, "list_purchase_orders", { status: "approved" })).result.structuredContent.orders;
    expect(listed.find((o: { ref: string }) => o.ref === ref).late).toBe(true);
  });
});
