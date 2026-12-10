import { McpServer, requireScopes, type ServerNotifier } from "@modelcontextprotocol/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_HTML } from "../dist/widgets.generated";
import { dashboardSchema, inventoryDashboard, reorderForm, reorderFormSchema } from "./dashboard";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { errorCode, ToolProblem } from "./db";
import { logToolCall, type Outcome } from "./log";
import { errorName, traced } from "./trace";
import { inviteMember, MemberProblem, removeMember } from "./members";
import { companySettingsSchema, getCompanySettings, settingsSchema, updateCompanySettings } from "./settings";
import { envelopeFor, listCompanyMembers, listMyCompanies, type Role, type TenantContext } from "./tenant";
import { RATE_LIMIT, READ_RATE_LIMIT, userStateFor } from "./user-state";
import { confirmationCodec, confirmationTokenArg, confirmFirst, type Confirmation } from "./confirm";
import { READ_SCOPE, WRITE_SCOPE } from "./auth-config";
import { auditEntrySchema, listAudit, recordAudit } from "./audit";
import { noteUntrusted, untrusted } from "./untrusted";
import { RELEASE } from "./release";
import { addedDocumentSchema, addSupplierDocument, parseTerms, searchSupplierTerms, termsSearchSchema } from "./supplier-terms";
import { startPoRun, wakePoRun } from "./po-workflow";
import { IMPORT_KINDS, IMPORT_ROLE, importStatus, importStatusSchema, MAX_CSV_CHARS, startImport, type ImportKind } from "./imports";
import { listSuppliers, movementResultSchema, recordStockMovement, showStock, skuArg, stockRowSchema, supplierSchema } from "./inventory";
import {
  approvePurchaseOrder,
  cancelPurchaseOrder,
  confirmDelivery,
  createPurchaseOrder,
  describePo,
  getPurchaseOrder,
  listPurchaseOrders,
  PO_STATUSES,
  poRefArg,
  poSummarySchema,
  purchaseOrderSchema,
  type PoStatus,
} from "./purchase-orders";

// Bindings such as env.AUTH_DB and env.HYPERDRIVE are configuration, the same for
// every request, so reading them from cloudflare:workers is safe. Request data
// never goes in module scope. Every Neon query goes through forTenant (db.ts).

// A failed call the model can recover from: isError plus a message saying what to do next.
export function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

/** The 403-style refusal for a staff member calling a manager-only tool. */
export function forbidden(what: string) {
  return { ...toolError(`Forbidden (403): only managers can ${what}. Ask a manager of your company to do this.`), forbidden: true };
}

/** Logs the real error for us, and gives the model a message it can act on. */
export function databaseError(error: unknown) {
  // A problem the user can fix gets its own message; nothing was saved.
  if (error instanceof ToolProblem) return toolError(error.message);
  // Only the error code goes to the logs, never row values (see errorCode).
  console.error(JSON.stringify({ event: "inventory_query_failed", error: errorCode(error) }));
  return toolError("The inventory database could not be reached just now. Try again in a moment; if it keeps failing, tell the user.");
}

const ROLES = ["manager", "staff"] as const satisfies readonly Role[];

// The widgets this server serves. Names match widgets/<name>/ and
// scripts/build-widgets.ts. The URI is versioned so a host that caches widget
// pages fetches the new page after a change: bump it when a widget changes.
const WIDGET_VERSION = "v1";
type WidgetName = keyof typeof WIDGET_HTML;
const widgetUri = (name: WidgetName) => `ui://stockroom-inventory/${WIDGET_VERSION}/${name}.html`;
export const WIDGETS: { name: WidgetName; uri: string; title: string; description: string }[] = [
  { name: "stock-table", uri: widgetUri("stock-table"), title: "Stock table", description: "Stock on hand from show_stock: sortable, low products flagged, and a button that asks for the reorder form." },
  { name: "reorder-form", uri: widgetUri("reorder-form"), title: "Reorder form", description: "The low products from open_reorder_form with suggested quantities and each supplier's price; creates one purchase order per supplier." },
  { name: "po-card", uri: widgetUri("po-card"), title: "Purchase order", description: "One purchase order: lines, total, progress and history, with the next step for its status (approve, confirm delivery, cancel)." },
  { name: "inventory-dashboard", uri: widgetUri("inventory-dashboard"), title: "Inventory dashboard", description: "The manager's KPIs from show_inventory_dashboard: stock value, low stock, orders waiting for approval and late deliveries." },
];

const isReadOnly = (config: unknown) => (config as { annotations?: { readOnlyHint?: boolean } }).annotations?.readOnlyHint === true;

/**
 * Step 16: least privilege per tool. A read-only tool needs the stockroom:read
 * scope, every other tool stockroom:write. requireScopes is the SDK v2 check: the
 * transport answers a token without the scope with 403 and an RFC 6750
 * insufficient_scope challenge naming it, before the tool runs. It checks only the
 * token's scopes; whether the user is a MANAGER is our own check, against the
 * database on every request (tenant.ts), inside each manager tool.
 */
function withScope(config: unknown): unknown {
  const c = config as { scopeChallenge?: unknown; title?: string; annotations?: Record<string, unknown> };
  // Directories read annotations.title, so every tool's title is copied there too.
  const annotations = c.title && c.annotations && !c.annotations.title ? { ...c.annotations, title: c.title } : c.annotations;
  if (c.scopeChallenge) return { ...c, annotations };
  return { ...c, annotations, scopeChallenge: requireScopes(isReadOnly(config) ? READ_SCOPE : WRITE_SCOPE) };
}

/** An output schema for a destructive tool: the result, or (fallback first call) a confirmation request. */
export function orConfirmation<T extends z.ZodObject>(schema: T) {
  return schema.partial().extend({
    confirmation_required: z.boolean().optional().describe("true when nothing was done yet: show the summary to the user and call again with confirmation_token."),
    summary: z.string().optional(),
    confirmation_token: z.string().optional(),
    expires_in_seconds: z.number().int().optional(),
  });
}

/**
 * Builds a brand-new MCP server for ONE request (createMcpHandler calls this
 * every time), so no request can see another request's data.
 *
 * `ctx` is the tenant context (company, user, current role), resolved by
 * tenant.ts for THIS request from the verified token. Every query runs through
 * forTenant(ctx); no tool takes a company or user as an argument, and no tool
 * accepts SQL.
 */
export function createServer(_notify: ServerNotifier, ctx: TenantContext): McpServer {
  // Step 16: the HMAC codec that seals every confirmation (src/confirm.ts), bound to
  // THIS caller's company and user. Its verify runs on every echoed requestState
  // BEFORE a handler: a changed, expired or other-user state is refused with -32602.
  const codec = confirmationCodec(ctx, env.CONFIRM_SECRET);
  const server = new McpServer(
    { name: "learn-mcp-step-21", title: "Stockroom Inventory", version: RELEASE },
    { requestState: { verify: (state, sctx) => codec.verify(state, sctx) } },
  );

  // Every tool goes through this wrapper, which writes one log line per call
  // (src/log.ts). `any` because registerTool's overloads can't be re-typed
  // generically; the result is cast back to registerTool's own type.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const registerTool = ((name: string, config: unknown, handler: (...args: any[]) => Promise<any>) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (server.registerTool as any)(name, withScope(config), async (...args: any[]) =>
      // Step 17: one span per tool call, so a trace reads "mcp.tool <name>" with its
      // Neon transaction, queue sends and Workflow calls nested inside (src/trace.ts).
      traced(`mcp.tool ${name}`, { "mcp.tool": name, "mcp.kind": isReadOnly(config) ? "read" : "write", "request.id": ctx.requestId }, async (span) => {
      const started = Date.now();
      const readOnly = isReadOnly(config);
      // One log line AND one audit row per call (step 16): who, which tool, when, the outcome.
      const finish = (outcome: Outcome, errorType: string | null = null) => {
        const ms = Date.now() - started;
        span?.setAttribute("mcp.outcome", outcome);
        logToolCall(ctx, name, readOnly ? "read" : "write", outcome, ms, errorType);
        recordAudit(ctx, name, outcome, ms);
      };
      try {
        // Defence in depth: the transport already refused a token without the
        // tool's scope (requireScopes, 403 insufficient_scope). Check again here, from
        // the verified token, so a tool can never run without its scope.
        const needed = readOnly ? READ_SCOPE : WRITE_SCOPE;
        if (!ctx.scopes.includes(needed)) {
          finish("forbidden");
          return toolError(`Forbidden (403): this connection was not granted the "${needed}" permission. Disconnect and connect the server again, and allow it.`);
        }
        // Every tool first spends one call from the user's limit, kept in the
        // user's own Durable Object. One place, so a new tool can't forget the check.
        const rate = await userState().hit(undefined, readOnly ? "read" : "write");
        if (!rate.allowed) {
          finish("rate_limited");
          const limit = readOnly ? `${READ_RATE_LIMIT} reads` : `${RATE_LIMIT} changes`;
          return {
            ...toolError(`Rate limit reached: at most ${limit} per user per minute. Nothing was done. Wait ${rate.retryAfterSeconds} seconds, then call ${name} again.`),
            _meta: { retryAfterSeconds: rate.retryAfterSeconds },
          };
        }
        const result = await handler(...args);
        const outcome: Outcome =
          result?.resultType === "input_required" || result?.structuredContent?.confirmation_required
            ? "confirmation_asked"
            : result?.forbidden
              ? "forbidden"
              : result?.isError
                ? "error"
                : "ok";
        finish(outcome);
        if (result?.forbidden) delete result.forbidden;
        return noteUntrusted(result);
      } catch (error) {
        finish("threw", errorName(error));
        throw error;
      }
    }))) as typeof server.registerTool;

  /**
   * Step 16: the confirmation gate for destructive tools, called after the role
   * check and before anything changes (src/confirm.ts).
   */
  const confirm = (tool: string, args: Record<string, unknown>, extra: unknown, c: Confirmation) => confirmFirst(codec, tool, args, extra, c);

  // This user's own Durable Object, named from the verified company and user.
  const userState = () => userStateFor(env.USER_STATE, ctx);

  // -------------------------------------------------------------------------
  // MCP Apps widgets. Each is one self-contained HTML page (React, bundled by
  // scripts/build-widgets.ts) served as a ui:// resource. A tool points at its
  // widget with _meta.ui.resourceUri; the host renders the page in a sandboxed
  // iframe and hands it the tool's structuredContent. Hosts without MCP Apps show
  // the tool's text, so every tool still answers in text too. The pages hold no
  // data, so the same HTML is safe for every company.
  // -------------------------------------------------------------------------
  const apps = { registerTool }; // registerAppTool needs only registerTool, so it goes through the wrapper
  for (const widget of WIDGETS) {
    registerAppResource(server, widget.title, widget.uri, { description: widget.description }, async () => ({
      contents: [{ uri: widget.uri, mimeType: RESOURCE_MIME_TYPE, text: WIDGET_HTML[widget.name] }],
    }));
  }

  // -------------------------------------------------------------------------
  // Stock and suppliers (src/inventory.ts).
  // -------------------------------------------------------------------------
  registerAppTool(
    apps,
    "show_stock",
    {
      title: "Show stock on hand",
      description:
        "Shows how much of each product the company has, its reorder point and whether it is low (below the reorder point), lowest first. Use it when the user asks what is in stock, what is running low, or needs a product's SKU. Call it again for each such question, even if an earlier answer is in the chat: stock changes between calls. Filter with search (part of a SKU or name) or low_only.",
      inputSchema: z.object({
        search: z.string().trim().min(1).max(60).optional().describe("Part of a SKU or product name, e.g. 'rice'."),
        low_only: z.boolean().default(false).describe("Only products below their reorder point."),
        limit: z.number().int().min(1).max(100).default(50).describe("How many products, 1 to 100. Defaults to 50."),
      }),
      outputSchema: z.object({ products: z.array(stockRowSchema), total: z.number().int().describe("How many products match, even beyond limit.") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("stock-table") } },
    },
    async ({ search, low_only, limit }: { search?: string; low_only: boolean; limit: number }) => {
      try {
        const stock = await showStock(ctx, { search, lowOnly: low_only, limit });
        const rows = stock.products.map((p) => `- ${p.sku} ${untrusted(p.name)}: ${p.on_hand} ${untrusted(p.unit)} on hand, reorder point ${p.reorder_point}${p.low ? " (LOW)" : ""}`);
        const more = stock.total > stock.products.length ? `\n${stock.total - stock.products.length} more not shown; narrow the search.` : "";
        return { content: [{ type: "text", text: rows.length ? rows.join("\n") + more : "No products match." }], structuredContent: stock };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerTool(
    "list_suppliers",
    {
      title: "List suppliers",
      description:
        "Lists the company's suppliers with their email, usual delivery time in days and the products each sells at its current price. Use it when the user asks who sells a product or at what price, or when an order's supplier is not named.",
      inputSchema: z.object({}),
      outputSchema: z.object({ suppliers: z.array(supplierSchema) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const suppliers = await listSuppliers(ctx);
        const text = suppliers
          .map((s) => `- ${untrusted(s.name)} <${s.email}>, delivers in ${s.lead_time_days} day(s): ${s.products.map((p) => `${p.sku} at ${p.unit_price}`).join(", ") || "no prices yet"}`)
          .join("\n");
        return { content: [{ type: "text", text: text || "No suppliers yet." }], structuredContent: { suppliers } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerTool(
    "record_stock_movement",
    {
      title: "Record a stock adjustment or count",
      description:
        "Records a change in stock that isn't a delivery. kind 'count': quantity is what was counted on the shelf, and the difference from the stock on hand is recorded (a matching count records nothing). kind 'adjustment': quantity is the change itself, e.g. -2 for two broken bottles. A reason is required. Stock can't go below zero. For a count, call it directly with what was counted: the server works out the difference, so there is no need to read the stock first. For more than one product at once (a pasted list or CSV), use import_csv instead of one call per row. Deliveries are recorded with confirm_delivery, not here.",
      inputSchema: z.object({
        sku: skuArg,
        kind: z.enum(["count", "adjustment"]).describe("count: quantity is the shelf count. adjustment: quantity is the change (+ or -)."),
        quantity: z.number().int().min(-100000).max(100000),
        reason: z.string().trim().min(3).max(200).describe("Why, in a few words, e.g. 'monthly count' or 'two bottles broken'."),
      }),
      outputSchema: movementResultSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args: { sku: string; kind: "count" | "adjustment"; quantity: number; reason: string }) => {
      try {
        const moved = await recordStockMovement(ctx, args);
        const text =
          moved.change === 0
            ? `The count matches: ${moved.on_hand_after} of ${moved.sku} on hand. Nothing was recorded.`
            : `Recorded ${moved.change > 0 ? "+" : ""}${moved.change} ${moved.sku} (${moved.kind}). On hand: ${moved.on_hand_before} -> ${moved.on_hand_after}.`;
        return { content: [{ type: "text", text }], structuredContent: moved };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerTool(
    "import_csv",
    {
      title: "Import a stock count or a price list (CSV)",
      description:
        "Imports up to 500 rows in the background. Use it whenever the user pastes or uploads a shelf count or a price list with several rows, even a short one. kind 'stock_count': header sku,counted, one product per row with the quantity counted on the shelf; the difference from stock on hand is recorded as a count. kind 'price_list' (managers only): header sku,unit_price, plus supplier (its name or email, as the user gave it; no need to look it up first); each price becomes that supplier's current price. Bad rows are skipped with a reason and the rest still import. It returns an import ID at once: call get_import_status with it to see progress and each failed row's reason. Calling it twice imports twice.",
      inputSchema: z.object({
        kind: z.enum(IMPORT_KINDS).describe("stock_count or price_list."),
        csv: z.string().min(1).max(MAX_CSV_CHARS).describe("The CSV text, header line first."),
        supplier: z.string().trim().min(1).max(200).optional().describe("price_list only: the supplier's name or email."),
      }),
      outputSchema: z.object({ import_id: z.string(), rows: z.number().int(), batches: z.number().int() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args: { kind: ImportKind; csv: string; supplier?: string }) => {
      try {
        if (IMPORT_ROLE[args.kind] === "manager" && ctx.role !== "manager") return forbidden("import a supplier's price list (a stock count is open to everyone)");
        const started = await startImport(ctx, args, envelopeFor(ctx));
        return {
          content: [{ type: "text", text: `Import ${started.import_id} started: ${started.rows} row(s) in ${started.batches} batch(es). Call get_import_status with this ID to follow it.` }],
          structuredContent: started,
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerTool(
    "get_import_status",
    {
      title: "Get an import's status",
      description:
        "Shows an import started with import_csv: rows done, failed, refused and still waiting, and the first 10 problem rows with their reasons. state 'stopped' means the person who started it lost the right to import, so the remaining rows were refused.",
      inputSchema: z.object({ import_id: z.uuid().describe("The ID import_csv returned.") }),
      outputSchema: importStatusSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ import_id }: { import_id: string }) => {
      try {
        const status = await importStatus(ctx, import_id);
        if (!status) return toolError(`There is no import ${import_id} in this company.`);
        const lines = [
          `Import ${status.import_id} (${status.kind.replace("_", " ")}) is ${status.state}: ${status.rows_done} done, ${status.rows_failed} failed, ${status.rows_refused} refused, ${status.rows_waiting} waiting, of ${status.total_rows}.`,
          ...status.problems.map((p) => `- row ${p.row}: ${untrusted(p.reason)}`),
        ];
        return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: status };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerTool(
    "search_supplier_terms",
    {
      title: "Search supplier terms",
      description:
        "Searches the suppliers' terms (minimum orders, delivery days, payment, returns, damaged goods, discounts) by MEANING and returns up to three matching rules, each with its supplier, document and rule number. Use it whenever the user asks what a supplier allows or charges. Answer ONLY from the passages returned and cite each as '<supplier>, <document> rule <line>'. If abstained is true, the stored terms don't cover the question: say so, and suggest asking the supplier. Never guess a term.",
      inputSchema: z.object({
        question: z.string().trim().min(3).max(500).describe("The user's question in their own words."),
        supplier: z.string().trim().min(1).max(200).optional().describe("Only this supplier's terms (its name or email, as the user gave it). Leave out to search all."),
      }),
      outputSchema: termsSearchSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question, supplier }: { question: string; supplier?: string }) => {
      try {
        const result = await searchSupplierTerms(ctx, question, supplier);
        const text = result.abstained
          ? "No supplier term covers this question closely enough. Tell the user the stored terms don't say, and suggest asking the supplier. Do not guess."
          : `Matching supplier terms (cite them as "<supplier>, <document> rule <line>"):\n` +
            result.passages.map((p) => `- ${untrusted(p.supplier)}, ${p.document} rule ${p.line}: ${untrusted(p.text)}`).join("\n");
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerTool(
    "add_supplier_document",
    {
      title: "Add or replace a supplier's terms (managers only)",
      description:
        "Saves a supplier's terms so search_supplier_terms can find them, or replaces a document with the same document_id. Write the terms as numbered rules, one per line ('1. ...', '2. ...'); each rule becomes one searchable passage. Replacing keeps the old version, but searches use only the newest. Only managers may use it. The server itself asks the user to confirm before anything changes, so call it as soon as the user asks and don't ask for a separate confirmation in chat first.",
      inputSchema: z.object({
        supplier: z.string().trim().min(1).max(200).describe("The supplier's name or email, as the user gave it."),
        document_id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).describe("A short id in lower-case letters, digits and dashes, e.g. 'karachi-grains-terms'. The same id replaces that document."),
        title: z.string().trim().min(1).max(200),
        content: z.string().min(1).max(20000).describe("The rules, numbered one per line. At most 50 rules."),
        confirmation_token: confirmationTokenArg,
      }),
      outputSchema: orConfirmation(addedDocumentSchema),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args: { supplier: string; document_id: string; title: string; content: string; confirmation_token?: string }, extra: unknown) => {
      if (ctx.role !== "manager") return forbidden("add or replace supplier terms");
      try {
        const rules = parseTerms(args.content);
        const gate = await confirm("add_supplier_document", args, extra, {
          summary: `This saves "${args.title}" (${args.document_id}) with ${rules.length} rule(s) as ${args.supplier}'s newest terms. search_supplier_terms will answer from it for everyone in the company.`,
          word: args.document_id,
        });
        if (!gate.proceed) return gate.result;
        const added = await addSupplierDocument(ctx, args);
        const text = added.changed
          ? `Saved "${untrusted(added.title)}" for ${untrusted(added.supplier)} as version ${added.version} with ${added.rules} rules. search_supplier_terms now answers from it.`
          : `That text is already version ${added.version}; nothing changed.`;
        return { content: [{ type: "text", text }], structuredContent: added };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerAppTool(
    apps,
    "open_reorder_form",
    {
      title: "Open the reorder form",
      description:
        "Opens a reorder form, inline in the chat, for the products below their reorder point (or the SKUs given): stock on hand, what is already on order, a suggested quantity and every supplier's price, cheapest first. The user adjusts it and presses Create, which makes one purchase order per supplier. It saves nothing by itself. Use it when the user wants to restock or reorder. In hosts without MCP Apps, read the suggestions to the user and call create_purchase_order for each supplier they agree to.",
      inputSchema: z.object({
        skus: z.array(skuArg).min(1).max(50).optional().describe("Only these products. Leave out for every product below its reorder point."),
      }),
      outputSchema: reorderFormSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("reorder-form") } },
    },
    async ({ skus }: { skus?: string[] }) => {
      try {
        const form = await reorderForm(ctx, skus);
        const text = form.products.length
          ? `Opened the reorder form. Nothing is saved until the user presses Create.\n` +
            form.products
              .map((p) => {
                const best = p.offers[0];
                const from = best ? ` from ${untrusted(best.supplier)} at ${best.unit_price}` : " (no supplier sells it)";
                return `- ${p.sku} ${untrusted(p.name)}: ${p.on_hand} on hand, ${p.on_order} on order; suggest ${p.suggested_qty}${p.suggested_qty ? from : " (already covered)"}`;
              })
              .join("\n")
          : "Nothing is below its reorder point" + (skus ? ", and none of those SKUs exist." : ".");
        return { content: [{ type: "text", text }], structuredContent: form };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerAppTool(
    apps,
    "show_inventory_dashboard",
    {
      title: "Show the inventory dashboard (managers only)",
      description:
        "Shows the manager's overview, inline in the chat: stock value, products below their reorder point, open purchase orders, orders waiting for approval and late deliveries. Use it when a manager asks how the stock is doing or what needs their attention. Only managers may use it.",
      inputSchema: z.object({}),
      outputSchema: dashboardSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("inventory-dashboard") } },
    },
    async () => {
      if (ctx.role !== "manager") return forbidden("see the inventory dashboard");
      try {
        const d = await inventoryDashboard(ctx);
        const k = d.kpis;
        const text =
          `Stock value ${k.stock_value} across ${k.products} products; ${k.low_stock} below reorder point.\n` +
          `${k.open_orders} open purchase order(s) worth ${k.open_order_value}; ${k.pending_approval} waiting for approval; ${k.late_deliveries} late.` +
          (d.late.length ? `\nLate: ${d.late.map((o) => `${o.ref} (${untrusted(o.supplier)}, ${o.days_late} day(s))`).join("; ")}` : "") +
          (d.waiting_approval.length ? `\nWaiting: ${d.waiting_approval.map((o) => `${o.ref} (${o.total})`).join("; ")}` : "");
        return { content: [{ type: "text", text }], structuredContent: d };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Purchase orders (src/purchase-orders.ts).
  // -------------------------------------------------------------------------
  registerAppTool(
    apps,
    "create_purchase_order",
    {
      title: "Create a purchase order",
      description:
        "Creates a purchase order to one supplier, at each product's current price from that supplier, waiting for a manager's approval (pending_approval). Nothing is sent to the supplier until a manager approves it. supplier is a name or email: when the user names the supplier, call this directly; it refuses a supplier that doesn't sell a product, saying which. Use list_suppliers first only when the user hasn't said who to order from. Calling it again with the same supplier and lines on the same day returns the order already made (already_created) instead of a second one.",
      inputSchema: z.object({
        supplier: z.string().trim().min(1).max(200).describe("The supplier's name or email, as the user gave it (it is matched without regard to case)."),
        lines: z
          .array(z.object({ sku: skuArg, quantity: z.number().int().min(1).max(100000) }))
          .min(1)
          .max(50)
          .refine((lines) => new Set(lines.map((l) => l.sku.toUpperCase())).size === lines.length, "Each SKU at most once; add the quantities together.")
          .describe("What to order: one line per product."),
        note: z.string().trim().max(500).optional().describe("Optional note for the approver or the supplier."),
      }),
      outputSchema: z.object({ po: purchaseOrderSchema, already_created: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("po-card") } },
    },
    async (args: { supplier: string; lines: { sku: string; quantity: number }[]; note?: string }) => {
      try {
        const created = await createPurchaseOrder(ctx, args);
        const head = created.already_created ? "This order was already created earlier today; nothing new was made." : "Created. A manager must approve it before it goes to the supplier.";
        return { content: [{ type: "text", text: `${head}\n${describePo(created.po)}` }], structuredContent: created };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerAppTool(
    apps,
    "get_purchase_order",
    {
      title: "Get a purchase order",
      description:
        "Gets one purchase order by its reference: supplier, lines, total, current status, when it is due and whether it is late, and its status history. Use it when the user asks about a specific order.",
      inputSchema: z.object({ ref: poRefArg }),
      outputSchema: purchaseOrderSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("po-card") } },
    },
    async ({ ref }: { ref: string }) => {
      try {
        const po = await getPurchaseOrder(ctx, ref);
        return { content: [{ type: "text", text: describePo(po) }], structuredContent: po };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerTool(
    "list_purchase_orders",
    {
      title: "List purchase orders",
      description:
        "Lists purchase orders newest first, optionally only one status (pending_approval, approved, sent, received or cancelled), with total, due date and whether each is late. Use pending_approval to find what waits for a manager. If next_cursor is not null, call again with it for the next page.",
      inputSchema: z.object({
        status: z.enum(PO_STATUSES).optional(),
        limit: z.number().int().min(1).max(50).default(20).describe("How many, 1 to 50. Defaults to 20."),
        cursor: z.string().regex(/^[0-9]{1,18}$/).optional().describe("next_cursor from the previous page."),
      }),
      outputSchema: z.object({ orders: z.array(poSummarySchema), next_cursor: z.string().nullable() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args: { status?: PoStatus; limit: number; cursor?: string }) => {
      try {
        const page = await listPurchaseOrders(ctx, args);
        const text = page.orders
          .map((o) => `- ${o.ref} ${untrusted(o.supplier)}: ${o.status.replace("_", " ")}, ${o.lines} line(s), total ${o.total}${o.expected_by ? `, due ${o.expected_by.slice(0, 10)}` : ""}${o.late ? " (LATE)" : ""}`)
          .join("\n");
        return { content: [{ type: "text", text: (text || "No purchase orders.") + (page.next_cursor ? "\nMore: call again with next_cursor." : "") }], structuredContent: page };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerAppTool(
    apps,
    "approve_purchase_order",
    {
      title: "Approve a purchase order (managers only)",
      description:
        "Approves a purchase order that is pending_approval. About a minute later the server sends it to the supplier (status sent), after checking the approver is still a manager; cancelling within that minute stops it. Its due date starts now (plus the supplier's delivery days), and the server records a reminder if the delivery is late. Only managers may use it. It returns the whole order, so there is no need to get_purchase_order first; when the user describes the order instead of giving its reference, find it with list_purchase_orders (status pending_approval). Approving an order that is already approved changes nothing, but restarts the sending if it had not started.",
      inputSchema: z.object({ ref: poRefArg }),
      outputSchema: z.object({ po: purchaseOrderSchema, changed: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("po-card") } },
    },
    async ({ ref }: { ref: string }) => {
      if (ctx.role !== "manager") return forbidden("approve purchase orders");
      try {
        const result = await approvePurchaseOrder(ctx, ref);
        // The approval is committed first; the run that sends it starts after. If
        // starting fails, approving again starts it (startPoRun starts only one).
        let sending = "";
        if (result.po.status === "approved") {
          try {
            sending = (await startPoRun(envelopeFor(ctx), result.po.ref, { newApproval: result.changed })) === "started" ? " It will be sent to the supplier in about a minute." : " It is on its way to the supplier.";
          } catch (error) {
            console.error(JSON.stringify({ event: "po_run_start_failed", org: ctx.orgId, requestId: ctx.requestId, error: errorName(error) }));
            sending = " Sending it could not be started just now: call approve_purchase_order again in a moment.";
          }
        } else if (result.po.status === "sent" || result.po.status === "received") {
          sending = ` It has already been ${result.po.status}.`;
        }
        const head = (result.changed ? "Approved." : "It was already approved; nothing changed.") + sending;
        return { content: [{ type: "text", text: `${head}\n${describePo(result.po)}` }], structuredContent: result };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerAppTool(
    apps,
    "cancel_purchase_order",
    {
      title: "Cancel a purchase order (managers only)",
      description:
        "Cancels a purchase order that has not been received yet. It can't be undone: to order again, create a new purchase order. When the user describes the order ('the oil order') instead of giving its reference, find it with list_purchase_orders first. Only managers may use it. The server itself asks the user to confirm before anything changes, so call it as soon as the user asks and don't ask for a separate confirmation in chat first.",
      inputSchema: z.object({
        ref: poRefArg,
        reason: z.string().trim().max(500).optional().describe("Why it is cancelled, kept with the order's history."),
        confirmation_token: confirmationTokenArg,
      }),
      outputSchema: orConfirmation(z.object({ po: purchaseOrderSchema, changed: z.boolean() })),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("po-card") } },
    },
    async (args: { ref: string; reason?: string; confirmation_token?: string }, extra: unknown) => {
      if (ctx.role !== "manager") return forbidden("cancel purchase orders");
      const gate = await confirm("cancel_purchase_order", args, extra, {
        summary: `This cancels purchase order ${args.ref}. The supplier should not deliver it, and it can't be undone.`,
        word: args.ref,
      });
      if (!gate.proceed) return gate.result;
      try {
        const result = await cancelPurchaseOrder(ctx, args.ref, args.reason);
        // Only an approved order has a run to wake.
        if (result.changed && result.po.history.some((h) => h.status === "approved")) await wakePoRun(ctx.orgId, result.po.ref);
        const head = result.changed ? "Cancelled." : "It was already cancelled; nothing changed.";
        return { content: [{ type: "text", text: `${head}\n${describePo(result.po)}` }], structuredContent: result };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerAppTool(
    apps,
    "confirm_delivery",
    {
      title: "Confirm a delivery (managers only)",
      description:
        "Use it as soon as the user says an order's goods arrived: call it even if you think the order may not be sent yet, because the server checks and explains. Records that a purchase order already sent to the supplier was delivered in full (an order that is only approved has not been sent yet, and is refused): every line is added to the stock and the order becomes received. When the user describes the order instead of giving its reference, find it with list_purchase_orders first. Only managers may use it. Confirming the same delivery twice adds nothing the second time. Partial deliveries are not supported: record a difference afterwards with record_stock_movement.",
      inputSchema: z.object({ ref: poRefArg }),
      outputSchema: z.object({ po: purchaseOrderSchema, changed: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("po-card") } },
    },
    async ({ ref }: { ref: string }) => {
      if (ctx.role !== "manager") return forbidden("confirm deliveries");
      try {
        const result = await confirmDelivery(ctx, ref);
        if (result.changed) await wakePoRun(ctx.orgId, result.po.ref);
        const head = result.changed ? "Delivery recorded; the stock went up." : "This delivery was already recorded; nothing changed.";
        return { content: [{ type: "text", text: `${head}\n${describePo(result.po)}` }], structuredContent: result };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  // -------------------------------------------------------------------------
  // The company: members, settings and the audit log.
  // -------------------------------------------------------------------------
  registerTool(
    "list_company_members",
    {
      title: "List company members (managers only)",
      description:
        "Lists the people in the user's current company with their role (manager or staff) and when they joined. Only managers may use it; for staff it returns a permission error. Use it when a manager asks who is on their team.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.enum(ROLES), joinedAt: z.string() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The role was looked up in the database for this very request, so a
      // demoted manager is refused at once.
      if (ctx.role !== "manager") return forbidden("list members");
      const members = await listCompanyMembers(env.AUTH_DB, ctx.orgId);
      const text = members.map((m) => `- ${untrusted(m.name)} <${m.email}>, ${m.role}, joined ${m.joinedAt.slice(0, 10)}`).join("\n");
      return { content: [{ type: "text", text: text || "No members found." }], structuredContent: { members } };
    },
  );

  registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "Lists the companies the user belongs to, with their role in each, and marks the one this connection works with. Use it when the user asks which companies they are in, or wants to work in another company. This connection always works with ONE company, chosen when the user connected; no tool can switch it. To work in another company, the user disconnects and connects the server again, then picks that company.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        companies: z.array(z.object({ name: z.string(), role: z.enum(ROLES), current: z.boolean() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const companies = await listMyCompanies(env.AUTH_DB, ctx);
      const text =
        companies.map((c) => `- ${untrusted(c.name)} (${c.role})${c.current ? " <- this connection" : ""}`).join("\n") +
        (companies.length > 1 ? "\nTo work in another company, disconnect and connect the server again, then choose it." : "");
      return { content: [{ type: "text", text }], structuredContent: { companies } };
    },
  );

  registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Gets the company's settings: its currency and how many days late a delivery may be before the manager is reminded. Use it before reporting money in the company's currency or explaining delivery reminders. saved is false while the company is still on the defaults. Settings can change at any time, so call it whenever the user asks about them.",
      inputSchema: z.object({}),
      outputSchema: companySettingsSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const settings = await getCompanySettings(ctx);
        const text = `Currency ${settings.currency}; a late delivery is reminded about after ${settings.reminder_after_days} day(s).${settings.saved ? ` (version ${settings.version})` : " (defaults, not yet saved by a manager)"}`;
        return { content: [{ type: "text", text }], structuredContent: settings };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerTool(
    "update_company_settings",
    {
      title: "Update company settings (managers only)",
      description:
        "Changes the company's currency and/or the days before a late delivery is reminded about. Only managers may use it. Give only the fields to change, with the new values the user asked for; the server itself asks the user to confirm before anything changes, so call it as soon as the user asks and don't ask for a separate confirmation in chat first. Each change is kept as a new version.",
      inputSchema: settingsSchema
        .partial()
        .extend({ confirmation_token: confirmationTokenArg })
        .refine((v) => Object.keys(v).some((k) => k !== "confirmation_token"), "Give at least one setting to change."),
      outputSchema: orConfirmation(companySettingsSchema),
      // It replaces the current values for everyone (destructive), and the same call
      // twice leaves the same settings (idempotent).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args: Partial<z.infer<typeof settingsSchema>> & { confirmation_token?: string }, extra: unknown) => {
      if (ctx.role !== "manager") return forbidden("change company settings");
      const { confirmation_token: _token, ...changes } = args;
      const asked = Object.entries(changes).map(([k, v]) => `${k} = ${v}`).join(", ");
      const gate = await confirm("update_company_settings", args, extra, {
        summary: `This changes the company's settings for every member: ${asked}.`,
        word: "UPDATE",
      });
      if (!gate.proceed) return gate.result;
      try {
        const settings = await updateCompanySettings(ctx, changes);
        const text = `Saved version ${settings.version}: currency ${settings.currency}, reminders after ${settings.reminder_after_days} day(s).`;
        return { content: [{ type: "text", text }], structuredContent: settings };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  registerTool(
    "invite_member",
    {
      title: "Invite someone to the company (managers only)",
      description:
        "Invites a person, by email, to join the company as staff or a manager, and returns a link for them. The server sends no email: give the link to the user to pass on. Only someone signed in with that exact email can accept it, within 2 days. Only managers may use it.",
      inputSchema: z.object({
        email: z.email().max(200).describe("The email of the person to invite."),
        role: z.enum(ROLES).default("staff").describe("Their role once they join: staff (stock and orders) or manager (also approves orders and manages the team). Defaults to staff."),
      }),
      outputSchema: z.object({ email: z.string(), role: z.enum(ROLES), expiresAt: z.string(), acceptUrl: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ email, role }: { email: string; role: Role }) => {
      if (ctx.role !== "manager") return forbidden("invite people");
      try {
        const invitation = await inviteMember(ctx, email, role);
        const text = `Invited ${invitation.email} as ${invitation.role}. Send them this link (valid until ${invitation.expiresAt.slice(0, 10)}): ${invitation.acceptUrl}`;
        return { content: [{ type: "text", text }], structuredContent: invitation };
      } catch (error) {
        if (error instanceof MemberProblem) return toolError(error.message);
        throw error;
      }
    },
  );

  registerTool(
    "remove_member",
    {
      title: "Remove someone from the company (managers only)",
      description:
        "Removes a person, by email, from the company. They lose access on their very next call, and their saved sign-ins for this company are revoked. It can't remove the caller themselves, so a company always keeps a manager. Only managers may use it. The server itself asks the user to confirm before anything changes, so call it as soon as the user asks and don't ask for a separate confirmation in chat first.",
      inputSchema: z.object({ email: z.email().max(200).describe("The email of the member to remove."), confirmation_token: confirmationTokenArg }),
      outputSchema: orConfirmation(z.object({ email: z.string() })),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args: { email: string; confirmation_token?: string }, extra: unknown) => {
      if (ctx.role !== "manager") return forbidden("remove people");
      const { email } = args;
      const gate = await confirm("remove_member", args, extra, {
        summary: `This removes ${email} from the company. They lose access on their next call and their sign-ins for this company are revoked. It can't be undone; they would need a new invitation.`,
        word: email,
      });
      if (!gate.proceed) return gate.result;
      try {
        const removed = await removeMember(ctx, email);
        return { content: [{ type: "text", text: `Removed ${removed.email} from the company. Their next call will be refused.` }], structuredContent: removed };
      } catch (error) {
        if (error instanceof MemberProblem) return toolError(error.message);
        throw error;
      }
    },
  );

  // The audit log (step 16): who called which tool, when, and how it ended. One
  // append-only Neon row per call, written by the wrapper above (src/audit.ts).
  registerTool(
    "list_audit_log",
    {
      title: "Show the company's audit log (managers only)",
      description:
        "Shows who in the company called which tool, when, and how it ended (ok, error, forbidden, rate_limited, confirmation_asked or threw), newest first. It never shows the arguments or results of a call. Use it when a manager asks who changed something or what happened recently. Only managers may use it. Optionally filter to one tool.",
      inputSchema: z.object({
        tool: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).optional().describe("Only calls of this tool, e.g. 'approve_purchase_order'."),
        limit: z.number().int().min(1).max(50).default(20).describe("How many entries, 1 to 50. Defaults to 20."),
      }),
      outputSchema: z.object({ entries: z.array(auditEntrySchema) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ tool, limit }: { tool?: string; limit: number }) => {
      if (ctx.role !== "manager") return forbidden("see the audit log");
      try {
        const entries = await listAudit(ctx, { limit, tool });
        const text = entries.length
          ? `Audit log, newest first:\n${entries.map((e) => `- ${e.at} ${e.who}: ${e.tool} -> ${e.outcome} (${e.duration_ms} ms)`).join("\n")}`
          : "No audited calls yet" + (tool ? ` for ${tool}.` : ".");
        return { content: [{ type: "text", text }], structuredContent: { entries } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  return server;
}
