import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { errorCode, forTenant, ToolProblem } from "./db";
import { createOrder, GROUPS, listOrders, salesSummary, type Cursor } from "./orders";
import {
  answerQuestion,
  COMPARISONS,
  compareDesigns,
  describeSchema,
  QUESTION_HELP,
  QUESTIONS,
} from "./sales";
import { listCompanyMembers, type Identity } from "./tenant";

// Bindings such as env.AUTH_DB and env.HYPERDRIVE are configuration, the same for
// every request, so reading them from cloudflare:workers is safe. Request data
// never goes in module scope. Every Neon query goes through forTenant (db.ts).

// A failed call the model can recover from: isError plus a message saying what to do next.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

/** Logs the real error for us, and gives the model a message it can act on. */
function databaseError(error: unknown) {
  // A problem the user can fix gets its own message; nothing was saved.
  if (error instanceof ToolProblem) return toolError(error.message);
  // Only the error code goes to the logs, never row values (see errorCode).
  console.error("sales query failed:", errorCode(error));
  return toolError("The sales database could not be reached just now. Try again in a moment; if it keeps failing, tell the user.");
}

const isoDate = z.iso.date();

/** Short text table for the model: one line per row, "key: value" pairs. */
function rowsAsText(rows: Record<string, unknown>[]): string {
  return rows.map((r) => "- " + Object.entries(r).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`).join(", ")).join("\n");
}

// The cursor is opaque to the model: base64url of the last row's date and id.
// It carries no company: a cursor pasted into another company's call still runs
// as that caller's company, inside their own forTenant.
const cursorSchema = z.object({ date: isoDate, id: z.number().int().positive() });

function encodeCursor(cursor: Cursor): string {
  return btoa(JSON.stringify(cursor)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Returns null for anything that isn't a cursor we made, instead of throwing. */
function decodeCursor(text: string): Cursor | null {
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(atob(text.replace(/-/g, "+").replace(/_/g, "/"))));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Builds a brand-new MCP server for ONE request (createMcpHandler calls this
 * every time), so no request can see another request's data.
 *
 * `identity` is the verified caller (user, company, current role), resolved by
 * tenant.ts for THIS request. Every query is scoped to identity.orgId; no tool
 * takes a company or user as an argument, and no tool accepts SQL.
 */
export function createServer(_notify: ServerNotifier, identity: Identity): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });
  const orgId = identity.orgId;

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describes the company's sales database: each table's purpose, its columns and types, its primary key, its foreign keys (which table it points to) and how many rows the company has in it. Use it when the user asks how the data is organised, what a table holds, or how tables relate, or before explaining a business answer. It returns the design only, never the data rows.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            purpose: z.string(),
            rows: z.number().int(),
            columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
            primaryKey: z.array(z.string()),
            foreignKeys: z.array(z.object({ columns: z.array(z.string()), references: z.string() })),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const tables = await forTenant(orgId, (db) => describeSchema(db, orgId), { readOnly: true });
        const text = tables
          .map(
            (t) =>
              `${t.name} (${t.rows} rows): ${t.purpose}\n  columns: ${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")}\n  primary key: (${t.primaryKey.join(", ")})` +
              (t.foreignKeys.length ? `\n  foreign keys: ${t.foreignKeys.map((f) => `(${f.columns.join(", ")}) -> ${f.references}`).join("; ")}` : ""),
          )
          .join("\n");
        return { content: [{ type: "text", text }], structuredContent: { tables } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answers one of ten fixed sales questions from the company's database, optionally for a date range. Use it for questions about revenue, products, customers or cities. Pick the closest question:\n" +
        QUESTIONS.map((q) => `- ${q}: ${QUESTION_HELP[q]}`).join("\n") +
        "\nRevenue is quantity times the price each line was sold at, in Pakistani rupees. If the user's question doesn't fit any of these, say so instead of forcing one.",
      inputSchema: z.object({
        question: z.enum(QUESTIONS).describe("Which question to answer."),
        from: isoDate.optional().describe("First day to include, YYYY-MM-DD. Leave out for no start limit."),
        to: isoDate.optional().describe("Day AFTER the last day to include, YYYY-MM-DD (so 2026-04-01 ends with March). Leave out for no end limit."),
        limit: z.number().int().min(1).max(25).default(12).describe("Most rows to return, 1 to 25. Defaults to 12 (a year of months)."),
      }),
      outputSchema: z.object({
        question: z.enum(QUESTIONS),
        from: z.string().nullable(),
        to: z.string().nullable(),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }) => {
      if (from && to && from >= to) return toolError(`'from' (${from}) must be before 'to' (${to}). 'to' is the day after the last day you want.`);
      try {
        const rows = await forTenant(orgId, (db) => answerQuestion(db, orgId, question, { from, to }, limit), { readOnly: true });
        const range = from || to ? ` (${from ?? "start"} to before ${to ?? "now"})` : "";
        const text = rows.length ? `${question}${range}:\n${rowsAsText(rows)}` : `No sales data for ${question}${range}.`;
        return { content: [{ type: "text", text }], structuredContent: { question, from: from ?? null, to: to ?? null, rows } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat sheet with the normalized tables",
      description:
        "Runs one comparison against the original flat spreadsheet (staging.flat_sales) and against the normalized tables, and lists the anomalies the flat design causes. Use it when the user asks why the old spreadsheet gave wrong or contradictory answers, or why the data was normalized. Comparisons:\n" +
        "- customer_cities: customers that appear with more than one city in the sheet (update anomaly)\n" +
        "- revenue_by_customer: totals the sheet gets wrong because some cells hold several prices\n" +
        "- order_count: rows in the sheet versus real orders and order lines\n" +
        "- products_by_category: false categories created by several values in one cell",
      inputSchema: z.object({
        comparison: z.enum(COMPARISONS).describe("Which comparison to run."),
      }),
      outputSchema: z.object({
        comparison: z.enum(COMPARISONS),
        flat: z.array(z.record(z.string(), z.unknown())),
        normalized: z.array(z.record(z.string(), z.unknown())),
        anomalies: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ comparison }) => {
      try {
        const result = await forTenant(orgId, (db) => compareDesigns(db, orgId, comparison), { readOnly: true });
        const text =
          `${comparison}\nFlat sheet:\n${rowsAsText(result.flat) || "- (no rows)"}\nNormalized tables:\n${rowsAsText(result.normalized) || "- (no rows)"}\n` +
          (result.anomalies.length ? `Anomalies:\n${result.anomalies.map((a) => `- ${a}`).join("\n")}` : "No anomalies found for this comparison.");
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "Lists the company's orders, newest first, one page at a time, with each order's customer, number of lines, units and total. Use it when the user wants to see, find or page through orders. Narrow it with a date range, part of a customer's name or email, or part of a product name. Every page also gives the number and total value of ALL orders that match, so for 'how many' or 'how much' questions you don't need to page. If nextCursor is not null there are more orders: pass it back as cursor, with the SAME filters, to get the next page. For totals by month, product or customer, use get_sales_summary instead.",
      inputSchema: z.object({
        from: isoDate.optional().describe("First order date to include, YYYY-MM-DD. Leave out for no start limit."),
        to: isoDate.optional().describe("Day AFTER the last order date to include, YYYY-MM-DD (2026-04-01 ends with March). Leave out for no end limit."),
        customer: z.string().trim().min(1).max(100).optional().describe("Part of the customer's name or email, any case, e.g. 'hassan'."),
        product: z.string().trim().min(1).max(100).optional().describe("Part of a product name, any case, e.g. 'rice'. Matches orders with any line for that product."),
        cursor: z.string().max(200).optional().describe("nextCursor from the previous page. Leave out for the first page."),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, 1 to 50. Defaults to 20."),
      }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            order_ref: z.string(),
            order_date: z.string(),
            customer: z.string(),
            city: z.string(),
            lines: z.number().int(),
            units: z.number().int(),
            total: z.number(),
          }),
        ),
        nextCursor: z.string().nullable(),
        matching: z.object({ orders: z.number().int(), revenue: z.number() }),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ from, to, customer, product, cursor, limit }) => {
      if (from && to && from >= to) return toolError(`'from' (${from}) must be before 'to' (${to}). 'to' is the day after the last day you want.`);
      const position = cursor ? decodeCursor(cursor) : null;
      if (cursor && !position) return toolError("That cursor isn't one this tool gave out. Call list_orders again without a cursor to start from the first page.");
      try {
        const page = await forTenant(orgId, (db) => listOrders(db, orgId, { from, to, customer, product }, position, limit), { readOnly: true });
        const nextCursor = page.next ? encodeCursor(page.next) : null;
        const head = `${page.matching.orders} matching orders, worth ${page.matching.revenue} PKR in all. This page: ${page.orders.length}.`;
        const text = page.orders.length
          ? `${head}\n${rowsAsText(page.orders as unknown as Record<string, unknown>[])}\n${nextCursor ? `More orders: call again with cursor "${nextCursor}" and the same filters.` : "This is the last page."}`
          : "No orders match these filters.";
        return { content: [{ type: "text", text }], structuredContent: { orders: page.orders, nextCursor, matching: page.matching } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Totals the company's sales, grouped by month, product or customer: orders, units and revenue for each group, the biggest first (months in date order), plus the grand total. Use it for questions like 'sales by month this year', 'which products sell most' or 'who are our biggest customers', and to look up exact product or customer names before create_order. Revenue is quantity times the price each line was sold at, in Pakistani rupees.",
      inputSchema: z.object({
        group_by: z.enum(GROUPS).describe("What to total by: month, product or customer."),
        from: isoDate.optional().describe("First day to include, YYYY-MM-DD. Leave out for no start limit."),
        to: isoDate.optional().describe("Day AFTER the last day to include, YYYY-MM-DD. Leave out for no end limit."),
        limit: z.number().int().min(1).max(25).default(12).describe("Most groups to return, 1 to 25. Defaults to 12."),
      }),
      outputSchema: z.object({
        group_by: z.enum(GROUPS),
        rows: z.array(z.object({ group: z.string(), orders: z.number().int(), units: z.number().int(), revenue: z.number() })),
        groups: z.number().int(),
        total: z.object({ group: z.string(), orders: z.number().int(), units: z.number().int(), revenue: z.number() }),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ group_by, from, to, limit }) => {
      if (from && to && from >= to) return toolError(`'from' (${from}) must be before 'to' (${to}). 'to' is the day after the last day you want.`);
      try {
        const summary = await forTenant(orgId, (db) => salesSummary(db, orgId, group_by, { from, to }, limit), { readOnly: true });
        const more = summary.groups > summary.rows.length ? ` Showing ${summary.rows.length} of ${summary.groups} groups.` : "";
        const text = summary.rows.length
          ? `Sales by ${group_by}: ${summary.total.orders} orders, ${summary.total.units} units, ${summary.total.revenue} PKR in all.${more}\n${rowsAsText(summary.rows as unknown as Record<string, unknown>[])}`
          : "No sales in this period.";
        return { content: [{ type: "text", text }], structuredContent: { group_by, ...summary } };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Records a NEW sales order for an existing customer of the company, with one or more product lines. Each line's price is the product's current list price, set by the database, not by you. Use it only when the user clearly asks to record or place an order, and confirm the customer, products and quantities with them first. The customer is given by email and products by their exact names; if you are unsure of a name, look it up with get_sales_summary first. It can't change or delete orders, and it can't create customers or products. Calling it twice creates two orders.",
      inputSchema: z.object({
        customer_email: z.email().max(200).describe("The email of an existing customer of the company."),
        order_date: isoDate.optional().describe("The order date, YYYY-MM-DD, not in the future. Leave out for today (UTC)."),
        lines: z
          .array(
            z.object({
              product: z.string().trim().min(1).max(100).describe("The product's exact name, any case, e.g. 'Basmati Rice 5kg'."),
              quantity: z.number().int().min(1).max(1000).describe("Units ordered, 1 to 1000."),
            }),
          )
          .min(1)
          .max(20)
          .describe("One line per product, 1 to 20 lines. Each product at most once: add up the quantity instead of repeating it."),
      }),
      outputSchema: z.object({
        order_ref: z.string(),
        order_date: z.string(),
        customer: z.string(),
        lines: z.array(z.object({ product: z.string(), quantity: z.number().int(), unit_price: z.number(), line_total: z.number() })),
        total: z.number(),
      }),
      // It adds data (not read-only) but never overwrites or deletes any
      // (not destructive), and two calls make two orders (not idempotent).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer_email, order_date, lines }) => {
      const today = new Date().toISOString().slice(0, 10);
      const orderDate = order_date ?? today;
      if (orderDate > today) return toolError(`The order date ${orderDate} is in the future. Use today (${today}) or an earlier date.`);
      const names = lines.map((l) => l.product.toLowerCase());
      const repeated = names.filter((n, i) => names.indexOf(n) !== i);
      if (repeated.length) return toolError(`Each product may appear once. "${repeated[0]}" is listed twice: combine its quantities into one line.`);
      try {
        const order = await forTenant(orgId, (db) => createOrder(db, orgId, { customerEmail: customer_email, orderDate, lines }));
        const text =
          `Created order ${order.order_ref} for ${order.customer} on ${order.order_date}, total ${order.total} PKR:\n` +
          order.lines.map((l) => `- ${l.quantity} x ${l.product} at ${l.unit_price} = ${l.line_total}`).join("\n");
        return { content: [{ type: "text", text }], structuredContent: order };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members (admins only)",
      description:
        "Lists the people in the user's current company with their role (admin or member) and when they joined. Only company admins may use it; for anyone else it returns a permission error. Use it when an admin asks who is in their team or company.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.enum(["admin", "member"]), joinedAt: z.string() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The role was looked up in the database for this very request, so a
      // demoted admin is refused at once.
      if (identity.role !== "admin") {
        return toolError("Forbidden (403): only company admins can list members. Ask an admin of your company to do this.");
      }
      const members = await listCompanyMembers(env.AUTH_DB, identity.orgId);
      const text = members.map((m) => `- ${m.name} <${m.email}>, ${m.role}, joined ${m.joinedAt.slice(0, 10)}`).join("\n");
      return { content: [{ type: "text", text: text || "No members found." }], structuredContent: { members } };
    },
  );

  return server;
}
