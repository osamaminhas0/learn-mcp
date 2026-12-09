import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { z } from "zod";
import { errorCode, forTenant, ToolProblem } from "./db";
import { publishAfterCommit } from "./events";
import { createOrder } from "./orders";
import { placementOf } from "./placement";
import { parseEnvelope, roleFrom, type Placement, type TenantContext, type TenantEnvelope } from "./tenant";
import { planIdSchema, type PlanId } from "./plans";
import { planStillCovers } from "./billing";

// Background bulk order imports (step 12).
//
//   bulk_import_orders (producer)          the Worker's queue() (consumer)
//   checks the CSV header and limits  -->  per message: re-check the envelope's
//   records the import in Neon             company and user, then one row at a
//   sends batches of 50 rows, each         time: create the order and record the
//   wrapped in the tenant envelope         row, keyed by (import, row number)
//
// Queues deliver AT LEAST once: a message may arrive twice, or be retried after
// a crash halfway. So every write is keyed by (company, import ID, row number):
// a row already recorded is skipped, and a second delivery racing the first is
// refused by the primary key, rolling back the order it was about to create.

export const IMPORT_HEADER = ["customer_email", "order_date", "product", "quantity"] as const;
export const MAX_CSV_CHARS = 50_000;
export const MAX_IMPORT_ROWS = 500;
export const BATCH_SIZE = 50;
/** Reasons are kept short: they go back to the model in get_import_status. */
const MAX_REASON = 300;

export interface CsvRow {
  /** 1 is the first row after the header, as the user counts them. */
  row: number;
  fields: string[];
}

/** One queue message: a batch of rows, and whose import it is. */
export interface ImportMessage {
  envelope: TenantEnvelope;
  importId: string;
  rows: CsvRow[];
  /** Step 20: the plan the import started on. A downgrade since then stops it. */
  plan?: PlanId;
}

const messageSchema = z.object({
  plan: planIdSchema.optional(),
  importId: z.uuid(),
  rows: z.array(z.object({ row: z.number().int().min(1).max(MAX_IMPORT_ROWS), fields: z.array(z.string().max(500)).max(20) })).min(1).max(BATCH_SIZE),
});

/** Reads a queue message body, which is untrusted until checked. Null if it isn't one of ours. */
export function parseImportMessage(body: unknown): ImportMessage | null {
  const envelope = parseEnvelope((body as { envelope?: unknown } | null)?.envelope);
  const parsed = messageSchema.safeParse(body);
  if (!envelope || !parsed.success) return null;
  return { envelope, ...parsed.data };
}

// ---------------------------------------------------------------------------
// The producer side: the CSV text from the tool call.

/** A small RFC 4180 reader: commas, double quotes ("" inside quotes), CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  // Blank lines (often a trailing newline) are not rows.
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

/** Checks the header and the limits. Each data row is validated later, by the consumer. */
export function prepareImport(csv: string): CsvRow[] {
  if (csv.length > MAX_CSV_CHARS) throw new ToolProblem(`The CSV is ${csv.length} characters; the limit is ${MAX_CSV_CHARS}. Split it into smaller imports.`);
  const [header, ...data] = parseCsv(csv.replace(/^﻿/, ""));
  const got = (header ?? []).map((h) => h.trim().toLowerCase());
  if (got.join(",") !== IMPORT_HEADER.join(",")) {
    throw new ToolProblem(`The first line must be exactly: ${IMPORT_HEADER.join(",")} (found: ${got.join(",") || "nothing"}). One order line per row.`);
  }
  if (!data.length) throw new ToolProblem("The CSV has a header but no rows to import.");
  if (data.length > MAX_IMPORT_ROWS) throw new ToolProblem(`The CSV has ${data.length} rows; the limit is ${MAX_IMPORT_ROWS} per import. Split it into smaller imports.`);
  return data.map((fields, i) => ({ row: i + 1, fields }));
}

/** Splits rows into queue messages of at most BATCH_SIZE rows, each carrying the envelope. */
export function messagesFor(envelope: TenantEnvelope, importId: string, rows: CsvRow[], plan?: PlanId): ImportMessage[] {
  const messages: ImportMessage[] = [];
  for (let i = 0; i < rows.length; i += BATCH_SIZE) messages.push({ envelope, importId, rows: rows.slice(i, i + BATCH_SIZE), ...(plan ? { plan } : {}) });
  return messages;
}

/** Records a new import for the caller's company (before any message is sent). */
export async function recordImport(ctx: Pick<TenantContext, "orgId" | "userId" | "tier" | "database">, importId: string, rows: CsvRow[]): Promise<void> {
  await forTenant(ctx, (db) =>
    db.query("INSERT INTO imports (org_id, import_id, started_by, total_rows, batches) VALUES ($1, $2, $3, $4, $5)", [
      ctx.orgId, importId, ctx.userId, rows.length, Math.ceil(rows.length / BATCH_SIZE),
    ]),
  );
}

// ---------------------------------------------------------------------------
// The consumer side.

const isoDate = z.iso.date();
const rowSchema = z.object({
  customer_email: z.email({ error: "customer_email is not an email address" }).max(200),
  order_date: isoDate.refine((d) => d <= new Date().toISOString().slice(0, 10), "order_date is in the future"),
  product: z.string().trim().min(1, "product is empty").max(100, "product is longer than 100 characters"),
  quantity: z.coerce.number({ error: "quantity is not a number" }).int("quantity is not a whole number").min(1, "quantity must be at least 1").max(1000, "quantity must be at most 1000"),
});

/** A row's fields as an order, or the reason it can't be one. */
function validateRow(fields: string[]): { ok: true; order: z.infer<typeof rowSchema> } | { ok: false; reason: string } {
  if (fields.length !== IMPORT_HEADER.length) return { ok: false, reason: `expected ${IMPORT_HEADER.length} columns, found ${fields.length}` };
  const parsed = rowSchema.safeParse(Object.fromEntries(IMPORT_HEADER.map((h, i) => [h, fields[i].trim()])));
  if (parsed.success) return { ok: true, order: parsed.data };
  return { ok: false, reason: parsed.error.issues.map((i) => (i.path[0] === "order_date" && i.code !== "custom" ? "order_date is not YYYY-MM-DD" : i.message)).join("; ") };
}

const short = (text: string) => (text.length > MAX_REASON ? text.slice(0, MAX_REASON - 1) + "…" : text);

async function recordRow(db: Client, orgId: string, importId: string, row: number, status: "failed" | "refused", reason: string) {
  await db.query(
    "INSERT INTO import_rows (org_id, import_id, row_number, status, reason) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
    [orgId, importId, row, status, short(reason)],
  );
}

/** Where the envelope's company lives, and whether its user may still import for it. */
export interface ImportAuthority {
  placement: Placement;
  /** null when the user is no longer a member of the company. */
  role: "admin" | "member" | null;
  /** Step 20: why the company's plan no longer covers this import, or null when it does. */
  planStop?: string | null;
}

/**
 * Re-checks, RIGHT NOW, the user who started the import: background work runs
 * after the request that started it, and the user may have been removed since.
 * Both roles may create orders (create_order has no admin check), so any current
 * member may import; a removed user may not.
 */
export async function authorityFor(envelope: TenantEnvelope, startedOn?: PlanId): Promise<ImportAuthority> {
  const member = await env.AUTH_DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(envelope.userId, envelope.orgId)
    .first<{ role: string }>();
  // Step 20: and the company's plan RIGHT NOW (Neon), against the one the import started on.
  const plan = await planStillCovers(envelope.orgId, startedOn);
  return { placement: await placementOf(envelope.orgId), role: member ? roleFrom(member.role) : null, planStop: plan.ok ? null : plan.reason };
}

/** What happened to one message's rows. */
export interface BatchOutcome {
  done: number;
  failed: number;
  refused: number;
  skipped: number;
}

/**
 * Processes one message, in ONE transaction in the company's own database. Each
 * row has its own savepoint, so a bad row is recorded as failed and the others go
 * on. Throws only for problems worth retrying (the database couldn't be reached),
 * and then the whole message rolls back and is retried; rows recorded by an
 * earlier delivery are skipped.
 */
export async function processImportMessage(message: ImportMessage, authority?: ImportAuthority): Promise<BatchOutcome | "unknown-import"> {
  const { envelope, importId } = message;
  const { placement, role, planStop } = authority ?? (await authorityFor(envelope, message.plan));
  const ctx = { orgId: envelope.orgId, ...placement };
  const outcome: BatchOutcome = { done: 0, failed: 0, refused: 0, skipped: 0 };

  return forTenant(ctx, async (db) => {
    // The import must belong to the envelope's company AND have been started by its user.
    const owner = await db.query<{ started_by: string }>("SELECT started_by FROM imports WHERE org_id = $1 AND import_id = $2", [ctx.orgId, importId]);
    if (owner.rows[0]?.started_by !== envelope.userId) return "unknown-import" as const;

    const already = await db.query<{ row_number: number }>(
      "SELECT row_number FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = ANY($3::int[])",
      [ctx.orgId, importId, message.rows.map((r) => r.row)],
    );
    const recorded = new Set(already.rows.map((r) => r.row_number));

    for (const { row, fields } of message.rows) {
      if (recorded.has(row)) { outcome.skipped++; continue; }
      if (!role) {
        await recordRow(db, ctx.orgId, importId, row, "refused", "Import stopped: the user who started it is no longer a member of this company, so no more rows were written.");
        outcome.refused++;
        continue;
      }
      if (planStop) {
        await recordRow(db, ctx.orgId, importId, row, "refused", planStop);
        outcome.refused++;
        continue;
      }
      const check = validateRow(fields);
      if (!check.ok) {
        await recordRow(db, ctx.orgId, importId, row, "failed", check.reason);
        outcome.failed++;
        continue;
      }
      await db.query("SAVEPOINT import_row");
      try {
        const order = await createOrder(db, ctx.orgId, {
          customerEmail: check.order.customer_email,
          orderDate: check.order.order_date,
          lines: [{ product: check.order.product, quantity: check.order.quantity }],
        }, envelope.userId);
        // The primary key is the idempotency guard: a racing duplicate delivery
        // fails here, and its order rolls back with the savepoint.
        await db.query("INSERT INTO import_rows (org_id, import_id, row_number, status, order_ref) VALUES ($1, $2, $3, 'done', $4)", [
          ctx.orgId, importId, row, order.order_ref,
        ]);
        await db.query("RELEASE SAVEPOINT import_row");
        outcome.done++;
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT import_row");
        if (error instanceof ToolProblem) {
          await recordRow(db, ctx.orgId, importId, row, "failed", error.message);
          outcome.failed++;
        } else if ((error as { code?: string }).code === "23505") {
          outcome.skipped++; // another delivery recorded this row first
        } else {
          throw error; // worth a retry: the whole message rolls back
        }
      }
    }
    return outcome;
  });
}

/** Marks every not-yet-recorded row of a dead message as failed, so the import can finish. */
export async function failDeadMessage(message: ImportMessage): Promise<number> {
  const placement = await placementOf(message.envelope.orgId);
  const ctx = { orgId: message.envelope.orgId, ...placement };
  return forTenant(ctx, async (db) => {
    const owner = await db.query("SELECT 1 FROM imports WHERE org_id = $1 AND import_id = $2", [ctx.orgId, message.importId]);
    if (!owner.rows[0]) return 0;
    let marked = 0;
    for (const { row } of message.rows) {
      const result = await db.query(
        "INSERT INTO import_rows (org_id, import_id, row_number, status, reason) VALUES ($1, $2, $3, 'failed', $4) ON CONFLICT DO NOTHING",
        [ctx.orgId, message.importId, row, "Gave up after several retries: the database could not be reached. Import this row again."],
      );
      marked += result.rowCount ?? 0;
    }
    return marked;
  });
}

/** The main queue's consumer. `process` is replaceable only so a test can simulate a database outage. */
export async function consumeImports(batch: MessageBatch<unknown>, process: typeof processImportMessage = processImportMessage): Promise<void> {
  for (const message of batch.messages) {
    const parsed = parseImportMessage(message.body);
    if (!parsed) {
      // Not one of ours, or tampered with: retrying can't fix it.
      console.error(JSON.stringify({ event: "import_message_rejected", id: message.id }));
      message.ack();
      continue;
    }
    try {
      const outcome = await process(parsed);
      console.log(JSON.stringify({ event: "import_batch", org: parsed.envelope.orgId, user: parsed.envelope.userId, requestId: parsed.envelope.requestId, importId: parsed.importId, outcome }));
      // Step 15: the batch committed, so its orders' events are in the outbox. Publish them.
      if (outcome !== "unknown-import" && outcome.done > 0) await publishAfterCommit(parsed.envelope);
      message.ack();
    } catch (error) {
      console.error(JSON.stringify({ event: "import_batch_retry", org: parsed.envelope.orgId, importId: parsed.importId, attempt: message.attempts, error: errorCode(error) }));
      message.retry();
    }
  }
}

/** The dead-letter queue's consumer. */
export async function consumeDeadImports(batch: MessageBatch<unknown>): Promise<void> {
  for (const message of batch.messages) {
    const parsed = parseImportMessage(message.body);
    if (!parsed) { message.ack(); continue; }
    try {
      const marked = await failDeadMessage(parsed);
      console.log(JSON.stringify({ event: "import_dead_letter", org: parsed.envelope.orgId, importId: parsed.importId, marked }));
      message.ack();
    } catch {
      message.retry();
    }
  }
}

// ---------------------------------------------------------------------------
// Status.

export const importStatusSchema = z.object({
  import_id: z.string(),
  state: z.enum(["running", "finished", "stopped"]),
  total_rows: z.number().int(),
  rows_done: z.number().int(),
  rows_failed: z.number().int(),
  rows_refused: z.number().int(),
  rows_waiting: z.number().int(),
  failures: z.array(z.object({ row: z.number().int(), reason: z.string() })).describe("The first 10 failed or refused rows."),
  failure_reasons: z.array(z.object({ reason: z.string(), rows: z.number().int() })).describe("The most common reasons, at most 5."),
  started_at: z.string(),
});
export type ImportStatus = z.infer<typeof importStatusSchema>;

/** One import of the caller's company, or null if there is none with that ID. */
export async function importStatus(ctx: Pick<TenantContext, "orgId" | "tier" | "database">, importId: string): Promise<ImportStatus | null> {
  return forTenant(ctx, async (db) => {
    const head = await db.query<{ total_rows: number; created_at: Date }>("SELECT total_rows, created_at FROM imports WHERE org_id = $1 AND import_id = $2", [ctx.orgId, importId]);
    if (!head.rows[0]) return null;
    const counts = await db.query<{ status: string; n: number }>(
      "SELECT status, count(*)::int AS n FROM import_rows WHERE org_id = $1 AND import_id = $2 GROUP BY status",
      [ctx.orgId, importId],
    );
    const n = (s: string) => counts.rows.find((c) => c.status === s)?.n ?? 0;
    const failures = await db.query<{ row: number; reason: string }>(
      "SELECT row_number AS row, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status <> 'done' ORDER BY row_number LIMIT 10",
      [ctx.orgId, importId],
    );
    const reasons = await db.query<{ reason: string; rows: number }>(
      `SELECT reason, count(*)::int AS rows FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status <> 'done'
       GROUP BY reason ORDER BY count(*) DESC, reason LIMIT 5`,
      [ctx.orgId, importId],
    );
    const total = head.rows[0].total_rows;
    const [done, failed, refused] = [n("done"), n("failed"), n("refused")];
    const waiting = total - done - failed - refused;
    return {
      import_id: importId,
      state: refused > 0 ? "stopped" : waiting === 0 ? "finished" : "running",
      total_rows: total,
      rows_done: done,
      rows_failed: failed,
      rows_refused: refused,
      rows_waiting: waiting,
      failures: failures.rows,
      failure_reasons: reasons.rows,
      started_at: head.rows[0].created_at.toISOString(),
    };
  }, { readOnly: true });
}
