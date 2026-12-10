import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadFixture, sqlAs } from "./db";
import { callTool, callToolOnce, connect, db, rpc, uniqueEmail, type Connection } from "./helpers";

// The MCP Apps widgets: the wiring a host relies on (tool -> _meta.ui.resourceUri
// -> a ui:// resource with the MCP Apps MIME type), that each page is
// self-contained (the iframe sandbox blocks outside scripts), and the data the
// reorder form and the dashboard are built from.

vi.setConfig({ testTimeout: 60_000 });

const MIME = "text/html;profile=mcp-app";
const WIDGET_TOOLS: Record<string, string> = {
  show_stock: "stock-table",
  open_reorder_form: "reorder-form",
  create_purchase_order: "po-card",
  get_purchase_order: "po-card",
  approve_purchase_order: "po-card",
  cancel_purchase_order: "po-card",
  confirm_delivery: "po-card",
  show_inventory_dashboard: "inventory-dashboard",
};

let manager: Connection;
let staff: Connection;

beforeAll(async () => {
  manager = await connect({ email: uniqueEmail("widget-manager"), name: "Widget Manager", signUp: true });
  await loadFixture(manager.orgId);
  const own = await connect({ email: uniqueEmail("widget-staff"), name: "Widget Staff", signUp: true });
  await db()
    .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), manager.orgId, own.userId, new Date().toISOString())
    .run();
  staff = await connect({ email: own.email, browser: own.browser, pickOrgId: manager.orgId });
});

describe("the MCP Apps wiring", () => {
  it("links each widget tool to its versioned ui:// page, in both the current and the older _meta key", async () => {
    const tools = (await rpc(manager.token, "tools/list")).result.tools as { name: string; _meta?: Record<string, unknown> & { ui?: { resourceUri?: string } } }[];
    for (const [tool, widget] of Object.entries(WIDGET_TOOLS)) {
      const meta = tools.find((t) => t.name === tool)?._meta;
      expect(meta?.ui?.resourceUri, tool).toMatch(new RegExp(`^ui://stockroom-inventory/v\\d+/${widget}\\.html$`));
      expect(meta?.["ui/resourceUri"], tool).toBe(meta?.ui?.resourceUri);
    }
    // Tools without a widget carry no ui link, so hosts show them as plain text.
    expect(tools.filter((t) => t._meta?.ui).map((t) => t.name).sort()).toEqual(Object.keys(WIDGET_TOOLS).sort());
  });

  it("serves every page as self-contained MCP Apps HTML within the size budget", async () => {
    const resources = (await rpc(manager.token, "resources/list")).result.resources as { uri: string; mimeType: string }[];
    expect(resources.map((r) => r.uri.split("/").pop()).sort()).toEqual(["inventory-dashboard.html", "po-card.html", "reorder-form.html", "stock-table.html"]);
    for (const resource of resources) {
      expect(resource.mimeType, resource.uri).toBe(MIME);
      const [page] = (await rpc(manager.token, "resources/read", { uri: resource.uri })).result.contents as { mimeType: string; text: string }[];
      expect(page.mimeType).toBe(MIME);
      expect(page.text).toMatch(/^<!doctype html>/i);
      expect(page.text).toContain('<div id="root">');
      expect(page.text).not.toMatch(/<script[^>]+src=/i);
      expect(page.text).not.toMatch(/<link[^>]+rel="stylesheet"/i);
      expect(page.text.length, resource.uri).toBeLessThan(600_000);
    }
  });
});

describe("open_reorder_form", () => {
  it("offers the low products with what is on order, a suggestion and every supplier cheapest first, and saves nothing", async () => {
    const count = async () => (await sqlAs<{ n: number }>("owner", manager.orgId, "SELECT count(*)::int AS n FROM purchase_orders WHERE org_id = $1", [manager.orgId]))[0].n;
    const before = await count();
    const reply = await callTool(staff.token, "open_reorder_form", {});
    expect(reply.result.structuredContent.products).toEqual([
      {
        sku: "RICE-5KG",
        name: "Basmati rice 5 kg",
        unit: "bag",
        on_hand: 7,
        on_order: 0,
        reorder_point: 10,
        suggested_qty: 40,
        offers: [{ supplier: "Karachi Grains", email: "orders@karachi-grains.example", unit_price: 1150, lead_time_days: 3 }],
      },
      {
        sku: "OIL-1L",
        name: "Cooking oil 1 L",
        unit: "bottle",
        on_hand: 12,
        on_order: 0,
        reorder_point: 15,
        suggested_qty: 30,
        offers: [{ supplier: "Karachi Grains", email: "orders@karachi-grains.example", unit_price: 580, lead_time_days: 3 }],
      },
    ]);
    expect(reply.result.content[0].text).toContain("Nothing is saved");
    expect(await count()).toBe(before);
  });

  it("an order already on its way covers the product, so the suggestion drops to 0", async () => {
    await callTool(staff.token, "create_purchase_order", { supplier: "Karachi Grains", lines: [{ sku: "OIL-1L", quantity: 30 }] });
    const products = (await callTool(staff.token, "open_reorder_form", {})).result.structuredContent.products as { sku: string; on_order: number; suggested_qty: number }[];
    expect(products.find((p) => p.sku === "OIL-1L")).toMatchObject({ on_order: 30, suggested_qty: 0 });
    expect(products.find((p) => p.sku === "RICE-5KG")).toMatchObject({ on_order: 0, suggested_qty: 40 });
  });

  it("given SKUs, offers those even when they are not low, and ignores unknown ones", async () => {
    const reply = await callTool(staff.token, "open_reorder_form", { skus: ["tea-500", "NOPE-1"] });
    const products = reply.result.structuredContent.products as { sku: string; suggested_qty: number; offers: { supplier: string }[] }[];
    expect(products.map((p) => p.sku)).toEqual(["TEA-500"]);
    expect(products[0].suggested_qty).toBe(0);
    expect(products[0].offers.map((o) => o.supplier)).toEqual(["Lahore Tea House"]);
  });
});

describe("show_inventory_dashboard", () => {
  it("is managers only", async () => {
    expect((await callToolOnce(staff.token, "show_inventory_dashboard", {})).result.content[0].text).toMatch(/^Forbidden \(403\)/);
  });

  it("adds up the stock and the open orders, and lists what waits and what is late", async () => {
    // A second, approved order, back-dated so it is 2 days past its 3-day lead time.
    const created = await callTool(staff.token, "create_purchase_order", { supplier: "Karachi Grains", lines: [{ sku: "RICE-5KG", quantity: 10 }] });
    const ref = created.result.structuredContent.po.ref as string;
    await callTool(manager.token, "approve_purchase_order", { ref });
    await sqlAs(
      "owner",
      manager.orgId,
      `UPDATE purchase_order_events e SET at = now() - interval '5 days' FROM purchase_orders o
        WHERE o.org_id = e.org_id AND o.id = e.po_id AND e.org_id = $1 AND o.ref = $2 AND e.status = 'approved'`,
      [manager.orgId, ref],
    );

    const d = (await callTool(manager.token, "show_inventory_dashboard", {})).result.structuredContent;
    // 7 x 1200 + 60 x 450 + 12 x 600
    expect(d.kpis).toEqual({
      stock_value: 42600,
      products: 3,
      low_stock: 2,
      open_orders: 2,
      open_order_value: 30 * 580 + 10 * 1150,
      pending_approval: 1,
      late_deliveries: 1,
    });
    expect(d.low_stock.map((p: { sku: string; on_order: number }) => [p.sku, p.on_order])).toEqual([
      ["RICE-5KG", 10],
      ["OIL-1L", 30],
    ]);
    expect(d.late).toEqual([expect.objectContaining({ ref, supplier: "Karachi Grains", status: "approved", total: 11500, days_late: 2 })]);
    expect(d.waiting_approval).toHaveLength(1);
    expect(d.waiting_approval[0]).toMatchObject({ status: "pending_approval", total: 17400, expected_by: null, days_late: 0 });
  });
});
