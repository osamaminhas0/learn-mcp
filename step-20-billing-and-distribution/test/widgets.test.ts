import { beforeAll, describe, expect, it } from "vitest";
import { loadFixture } from "./db";
import { callTool, connect, rpc, uniqueEmail, type Connection } from "./helpers";

// Step 9: the MCP Apps widgets. These tests check the wiring a host relies on
// (tool -> _meta.ui.resourceUri -> a ui:// resource with the MCP Apps MIME type),
// that each page is self-contained (the iframe sandbox blocks outside scripts),
// and that open_order_form only ever offers the caller's own customers and products.

const MIME = "text/html;profile=mcp-app";
const WIDGET_TOOLS: Record<string, string> = {
  list_orders: "orders-table",
  get_sales_summary: "sales-chart",
  open_order_form: "order-form",
  // Step 14: the TaskStatus widget, on the task-based tool and on its fallback status tool.
  generate_sales_report: "task-status",
  get_report_status: "task-status",
  // Step 19: the intent-driven dashboard.
  show_sales_dashboard: "sales-dashboard",
  // Step 20: the plan and usage card.
  get_my_plan: "plan-usage",
};

describe("the MCP Apps widgets", () => {
  let ali: Connection;

  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("ali"), name: "Ali", signUp: true });
    await loadFixture(ali.orgId);
  });

  it("links each widget tool to its ui:// page, in both the current and the older _meta key", async () => {
    const reply = await rpc(ali.token, "tools/list");
    const tools = reply.result.tools as { name: string; _meta?: Record<string, unknown> & { ui?: { resourceUri?: string } } }[];
    for (const [tool, widget] of Object.entries(WIDGET_TOOLS)) {
      const meta = tools.find((t) => t.name === tool)?._meta;
      expect(meta?.ui?.resourceUri, tool).toMatch(new RegExp(`^ui://stockroom/v\\d+/${widget}\\.html$`));
      // registerAppTool also writes the older flat key, for hosts that still read it.
      expect(meta?.["ui/resourceUri"], tool).toBe(meta?.ui?.resourceUri);
    }
    // Tools without a widget carry no ui link, so hosts show them as plain text.
    expect(tools.filter((t) => t._meta?.ui).map((t) => t.name).sort()).toEqual(Object.keys(WIDGET_TOOLS).sort());
  });

  it("serves every linked page as self-contained MCP Apps HTML", async () => {
    const list = await rpc(ali.token, "resources/list");
    // Step 10 also lists the skills (skill://); the widget pages are the ui:// ones.
    const resources = (list.result.resources as { uri: string; mimeType: string; name: string }[]).filter((r) => r.uri.startsWith("ui://"));
    expect(resources).toHaveLength(6);
    for (const resource of resources) {
      expect(resource.mimeType, resource.uri).toBe(MIME);
      const read = await rpc(ali.token, "resources/read", { uri: resource.uri });
      const [page] = read.result.contents as { uri: string; mimeType: string; text: string }[];
      expect(page.mimeType).toBe(MIME);
      expect(page.text).toMatch(/^<!doctype html>/i);
      expect(page.text).toContain('<div id="root">');
      // Everything is inlined: no external script or stylesheet for the sandbox's CSP to block.
      expect(page.text).not.toMatch(/<script[^>]+src=/i);
      expect(page.text).not.toMatch(/<link[^>]+rel="stylesheet"/i);
      // A budget, so a dependency that balloons the bundle fails the build here.
      expect(page.text.length, resource.uri).toBeLessThan(600_000);
    }
  });

  it("still answers in text for hosts without MCP Apps", async () => {
    const reply = await callTool(ali.token, "get_sales_summary", { group_by: "product" });
    expect(reply.result.content[0].text).toContain("Sales by product");
    expect(reply.result.structuredContent.rows.length).toBeGreaterThan(0);
  });

  it("open_order_form offers this company's customers and products and saves nothing", async () => {
    const before = await callTool(ali.token, "list_orders", {});
    const reply = await callTool(ali.token, "open_order_form", {});
    const form = reply.result.structuredContent;
    expect(form.customers.map((c: { email: string }) => c.email)).toEqual(["asim@example.pk", "bina@example.pk"]);
    expect(form.products).toEqual([
      { name: "Rice", list_price: 100 },
      { name: "Tea", list_price: 50 },
    ]);
    expect(form.prefill).toEqual({ customer_email: null, lines: [] });
    expect(reply.result.content[0].text).toContain("Nothing is saved");
    const after = await callTool(ali.token, "list_orders", {});
    expect(after.result.structuredContent.matching).toEqual(before.result.structuredContent.matching);
  });

  it("open_order_form keeps prefill that matches the catalog, in the catalog's spelling, and drops the rest", async () => {
    const reply = await callTool(ali.token, "open_order_form", {
      customer_email: "ASIM@example.pk",
      lines: [
        { product: "rice", quantity: 3 },
        { product: "Not A Product", quantity: 1 },
      ],
    });
    expect(reply.result.structuredContent.prefill).toEqual({ customer_email: "asim@example.pk", lines: [{ product: "Rice", quantity: 3 }] });
    expect(reply.result.content[0].text).toContain("1 product line(s) didn't match");
  });

  it("open_order_form matches a partial product name and a customer name when exactly one entry fits", async () => {
    // What a model sends when the user says "3 bags of rice for Asim": not the catalog's exact spelling.
    const reply = await callTool(ali.token, "open_order_form", {
      customer: "asim",
      lines: [
        { product: "Ric", quantity: 3 }, // part of "Rice"
        { product: "Brown Rice", quantity: 2 }, // longer than "Rice": a different product, so dropped
      ],
    });
    expect(reply.result.structuredContent.prefill).toEqual({
      customer_email: "asim@example.pk",
      lines: [{ product: "Rice", quantity: 3 }],
    });
  });

  it("open_order_form drops a partial name that fits more than one entry, or is too short to mean anything", async () => {
    // "i" is in "Asim" and "Bina"; "e" is in "Rice" and "Tea"; both are ambiguous, so the user picks.
    const reply = await callTool(ali.token, "open_order_form", {
      customer: "i",
      lines: [{ product: "e", quantity: 1 }],
    });
    expect(reply.result.structuredContent.prefill).toEqual({ customer_email: null, lines: [] });
    expect(reply.result.content[0].text).toContain("1 product line(s) didn't match");
    expect(reply.result.content[0].text).toContain("didn't match one customer");
  });

  it("the order the form places goes through create_order's own checks", async () => {
    // What the widget sends when the user presses Place order.
    const placed = await callTool(ali.token, "create_order", { customer_email: "bina@example.pk", lines: [{ product: "Tea", quantity: 2 }] });
    expect(placed.result.structuredContent.total).toBe(100); // the price comes from the database, not the form
    const tooMany = await callTool(ali.token, "create_order", { customer_email: "bina@example.pk", lines: [{ product: "Tea", quantity: 5000 }] });
    expect(tooMany.result.isError).toBe(true);
  });
});
