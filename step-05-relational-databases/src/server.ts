import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { withDatabase } from "./db";
import {
  answerQuestion,
  COMPARISONS,
  compareDesigns,
  describeSchema,
  QUESTION_HELP,
  QUESTIONS,
} from "./sales";
import { listCompanyMembers, type Identity } from "./tenant";

// Bindings and secrets such as env.DATABASE_URL are configuration, the same for
// every request, so reading them from cloudflare:workers is safe. Request data
// never goes in module scope.

// A failed call the model can recover from: isError plus a message saying what to do next.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

/** Logs the real error for us, and gives the model a message it can act on. */
function databaseError(error: unknown) {
  console.error("sales query failed:", error instanceof Error ? error.message : error);
  return toolError("The sales database could not be reached just now. Try again in a moment; if it keeps failing, tell the user.");
}

const isoDate = z.iso.date();

/** Short text table for the model: one line per row, "key: value" pairs. */
function rowsAsText(rows: Record<string, unknown>[]): string {
  return rows.map((r) => "- " + Object.entries(r).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`).join(", ")).join("\n");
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
  const server = new McpServer({ name: "learn-mcp-step-05", version: "1.0.0" });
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
        const tables = await withDatabase(env.DATABASE_URL, (db) => describeSchema(db, orgId));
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
        const rows = await withDatabase(env.DATABASE_URL, (db) => answerQuestion(db, orgId, question, { from, to }, limit));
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
        const result = await withDatabase(env.DATABASE_URL, (db) => compareDesigns(db, orgId, comparison));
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
