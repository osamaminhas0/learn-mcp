import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { z } from "zod";
import { errorCode, forTenant, ToolProblem } from "./db";
import { applyMovement } from "./inventory";
import { findSupplier } from "./purchase-orders";
import { currentRole, parseEnvelope, type Role, type TenantContext, type TenantEnvelope } from "./tenant";

// CSV imports through Cloudflare Queues.
//
//   import_csv (the producer)   checks the header and the limits, records the
//                               import, and sends the rows in batches of 50
//   consumeImports              one transaction per batch, one savepoint per row:
//                               a bad row is recorded with its reason and the rest
//                               go on; only an unexpected error retries the batch
//   consumeDeadImports          a batch that failed every retry lands here, and
//                               its rows are marked failed, so the import finishes
//
// Delivery is at least once, so every write is idempotent: a row's outcome is
// keyed by (org, import, row), and a count's movement carries a dedupe key.
//
// Authority at run time: before EACH row's write, the consumer re-reads the
// starter's role in D1. A removed member's remaining rows are refused; a price
// list is a manager's import, so a manager demoted mid-run has the rest refused too.

export const IMPORT_KINDS = ["stock_count", "price_list"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** The exact header each kind needs, and who may start it. */
export const IMPORT_HEADERS: Record<ImportKind, readonly string[]> = {
  stock_count: ["sku", "counted"],
  price_list: ["sku", "unit_price"],
};
export const IMPORT_ROLE: Record<ImportKind, Role> = { stock_count: "staff", price_list: "manager" };

export const MAX_CSV_CHARS = 50_000;
export const MAX_IMPORT_ROWS = 500;
export const BATCH_SIZE = 50;
const MAX_FIELD_CHARS = 100;
const MAX_COLUMNS = 10;
const MAX_REASON = 300;

export interface CsvRow {
  /** 1 is the first row after the header, as the user counts them. */
  row: number;
  fields: string[];
  /** Set by the producer for a row too big for a message: recorded as failed on its own. */
  problem?: string;
}

/** One queue message: a batch of rows, which import, and whose. */
export interface ImportMessage {
  envelope: TenantEnvelope;
  importId: string;
  kind: ImportKind;
  rows: CsvRow[];
}

const rowNumber = z.number().int().min(1).max(MAX_IMPORT_ROWS);
const messageSchema = z.object({
  importId: z.uuid(),
  kind: z.enum(IMPORT_KINDS),
  rows: z
    .array(z.object({ row: rowNumber, fields: z.array(z.string().max(MAX_FIELD_CHARS)).max(MAX_COLUMNS), problem: z.string().max(MAX_REASON).optional() }))
    .min(1)
    .max(BATCH_SIZE),
});

/** Reads a queue message body, which is untrusted until checked. Null if it isn't one of ours. */
export function parseImportMessage(body: unknown): ImportMessage | null {
  const envelope = parseEnvelope((body as { envelope?: unknown } | null)?.envelope);
  const parsed = messageSchema.safeParse(body);
  if (!envelope || !parsed.success) return null;
  return { envelope, ...parsed.data };
}

/** For a message that fails the full check: its envelope, import and row numbers, if those can still be read. */
function salvage(body: unknown): { envelope: TenantEnvelope; importId: string; rows: { row: number }[] } | null {
  const envelope = parseEnvelope((body as { envelope?: unknown } | null)?.envelope);
  const parsed = z.object({ importId: z.uuid(), rows: z.array(z.object({ row: rowNumber }).loose()).min(1).max(BATCH_SIZE) }).safeParse(body);
  if (!envelope || !parsed.success) return null;
  return { envelope, importId: parsed.data.importId, rows: parsed.data.rows.map((r) => ({ row: r.row })) };
}

// ---------------------------------------------------------------------------
// The producer's side.

/** A small RFC 4180 reader: commas, double quotes ("" inside quotes), CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

/** Checks the header and the limits. Each row's values are checked later, by the consumer. */
export function prepareImport(kind: ImportKind, csv: string): CsvRow[] {
  if (csv.length > MAX_CSV_CHARS) throw new ToolProblem(`The CSV is ${csv.length} characters; the limit is ${MAX_CSV_CHARS}. Split it into smaller imports.`);
  const header = IMPORT_HEADERS[kind];
  const [first, ...data] = parseCsv(csv.replace(/^﻿/, ""));
  const got = (first ?? []).map((h) => h.trim().toLowerCase());
  if (got.join(",") !== header.join(",")) {
    throw new ToolProblem(`A ${kind.replace("_", " ")} CSV's first line must be exactly: ${header.join(",")} (found: ${got.join(",").slice(0, 100) || "nothing"}).`);
  }
  if (!data.length) throw new ToolProblem("The CSV has a header but no rows to import.");
  if (data.length > MAX_IMPORT_ROWS) throw new ToolProblem(`The CSV has ${data.length} rows; the limit is ${MAX_IMPORT_ROWS} per import. Split it into smaller imports.`);
  return data.map((fields, i) => {
    if (fields.length > MAX_COLUMNS) return { row: i + 1, fields: [], problem: `expected ${header.length} columns, found ${fields.length}` };
    if (fields.some((f) => f.length > MAX_FIELD_CHARS)) return { row: i + 1, fields: [], problem: `a value is longer than ${MAX_FIELD_CHARS} characters` };
    return { row: i + 1, fields };
  });
}

/** Splits rows into messages of at most BATCH_SIZE, each checked against the CONSUMER's schema. */
export function messagesFor(envelope: TenantEnvelope, importId: string, kind: ImportKind, rows: CsvRow[]): ImportMessage[] {
  const messages: ImportMessage[] = [];
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const message = { envelope, importId, kind, rows: rows.slice(i, i + BATCH_SIZE) };
    if (!parseImportMessage(message)) throw new Error("Internal error: an import batch does not match the queue message schema.");
    messages.push(message);
  }
  return messages;
}

type StartCtx = Pick<TenantContext, "orgId" | "userId" | "role">;

/**
 * The import_csv tool: records the import, then sends its batches. If sending
 * fails, the import's rows stay "waiting", and the model is told to import again.
 */
export async function startImport(
  ctx: StartCtx,
  input: { kind: ImportKind; csv: string; supplier?: string },
  envelope: TenantEnvelope,
  // Replaceable only so a test can make the queue fail.
  queue: Pick<Queue<ImportMessage>, "sendBatch"> = env.IMPORT_QUEUE,
): Promise<{ import_id: string; rows: number; batches: number }> {
  if (IMPORT_ROLE[input.kind] === "manager" && ctx.role !== "manager") {
    throw new ToolProblem("Only a manager can import a supplier's price list. A stock count can be imported by anyone.");
  }
  if (input.kind === "price_list" && !input.supplier) throw new ToolProblem("A price list needs the supplier: pass supplier (its name or email; list_suppliers shows them).");
  if (input.kind === "stock_count" && input.supplier) throw new ToolProblem("A stock count has no supplier: leave supplier out.");
  const rows = prepareImport(input.kind, input.csv);
  const importId = crypto.randomUUID();
  const messages = messagesFor(envelope, importId, input.kind, rows);
  await forTenant(ctx, async (db) => {
    const supplierId = input.supplier ? (await findSupplier(db, ctx.orgId, input.supplier)).id : null;
    await db.query("INSERT INTO imports (org_id, import_id, kind, supplier_id, started_by, total_rows, batches) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
      ctx.orgId,
      importId,
      input.kind,
      supplierId,
      ctx.userId,
      rows.length,
      messages.length,
    ]);
  });
  // Recorded first, sent after: a batch never names an import that doesn't exist.
  try {
    await queue.sendBatch(messages.map((body) => ({ body })));
  } catch (error) {
    // Nothing reached the queue, so no row will ever be processed. Close the
    // import (every row failed, with the reason) instead of leaving it "running"
    // forever, and tell the model plainly that nothing was imported.
    console.error(JSON.stringify({ event: "import_send_failed", org: ctx.orgId, importId, error: errorCode(error) }));
    await failDeadMessage({ envelope, importId, rows: rows.map((r) => ({ row: r.row })) }, NOT_QUEUED);
    throw new ToolProblem(`Nothing was imported: the import queue could not be reached just now (import ${importId} is closed, every row marked failed). Call import_csv again in a moment.`);
  }
  return { import_id: importId, rows: rows.length, batches: messages.length };
}

// ---------------------------------------------------------------------------
// The consumer's side.

const short = (text: string) => (text.length > MAX_REASON ? text.slice(0, MAX_REASON - 1) + "…" : text);

async function recordRow(db: Client, orgId: string, importId: string, row: number, status: "done" | "failed" | "refused", reason: string) {
  await db.query("INSERT INTO import_rows (org_id, import_id, row_number, status, reason) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING", [
    orgId,
    importId,
    row,
    status,
    short(reason),
  ]);
}

const sku = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/, "sku is not a SKU");
const countRow = z.object({
  sku,
  counted: z.string().trim().regex(/^\d{1,7}$/, "counted must be a whole number from 0 to 9999999").transform(Number),
});
const priceRow = z.object({
  sku,
  unit_price: z
    .string()
    .trim()
    .regex(/^\d{1,9}(\.\d{1,2})?$/, "unit_price must be a number with at most 2 decimals, like 1150 or 99.50"),
});

/** A row's values, or the reason they can't be used. */
function readRow<T>(schema: z.ZodType<T>, header: readonly string[], fields: string[]): { ok: true; value: T } | { ok: false; reason: string } {
  if (fields.length !== header.length) return { ok: false, reason: `expected ${header.length} columns, found ${fields.length}` };
  const parsed = schema.safeParse(Object.fromEntries(header.map((h, i) => [h, fields[i]])));
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reason: parsed.error.issues.map((i) => i.message).join("; ") };
}

/** One row's write, inside the row's savepoint. Returns what changed, or throws ToolProblem for a bad row. */
async function writeRow(db: Client, orgId: string, head: { kind: ImportKind; supplier_id: string | null }, importId: string, row: number, actor: string, fields: string[]): Promise<string> {
  const header = IMPORT_HEADERS[head.kind];
  if (head.kind === "stock_count") {
    const read = readRow(countRow, header, fields);
    if (!read.ok) throw new ToolProblem(read.reason);
    const product = await db.query<{ id: string }>("SELECT id FROM products WHERE org_id = $1 AND sku = $2", [orgId, read.value.sku]);
    if (!product.rows[0]) throw new ToolProblem(`there is no product with SKU ${read.value.sku}`);
    const moved = await applyMovement(db, orgId, {
      productId: product.rows[0].id,
      sku: read.value.sku,
      kind: "count",
      quantity: read.value.counted,
      reason: "Stock count import",
      actor,
      dedupeKey: `import:${importId}:${row}`,
    });
    return moved.change === 0 ? `${moved.sku}: count matches, ${moved.on_hand_after} on hand` : `${moved.sku}: ${moved.on_hand_before} -> ${moved.on_hand_after}`;
  }
  const read = readRow(priceRow, header, fields);
  if (!read.ok) throw new ToolProblem(read.reason);
  const product = await db.query<{ id: string }>("SELECT id FROM products WHERE org_id = $1 AND sku = $2", [orgId, read.value.sku]);
  if (!product.rows[0]) throw new ToolProblem(`there is no product with SKU ${read.value.sku}`);
  const current = await db.query<{ unit_price: string }>(
    "SELECT unit_price FROM supplier_prices WHERE org_id = $1 AND supplier_id = $2 AND product_id = $3 ORDER BY valid_from DESC, id DESC LIMIT 1",
    [orgId, head.supplier_id, product.rows[0].id],
  );
  const before = current.rows[0] ? Number(current.rows[0].unit_price) : null;
  const price = Number(read.value.unit_price);
  if (before === price) return `${read.value.sku}: price unchanged at ${price}`;
  await db.query("INSERT INTO supplier_prices (org_id, supplier_id, product_id, unit_price) VALUES ($1, $2, $3, $4)", [orgId, head.supplier_id, product.rows[0].id, price]);
  return `${read.value.sku}: ${before === null ? "new price" : `${before} ->`} ${price}`;
}

export interface BatchOutcome {
  done: number;
  failed: number;
  refused: number;
  skipped: number;
}

export interface ProcessOptions {
  /** The starter's role right now. Replaceable only so a test can change it between two rows. */
  roleNow?: (envelope: TenantEnvelope) => Promise<Role | null>;
}

/**
 * Processes one message in ONE transaction. Each row has its own savepoint, so a
 * bad row is recorded as failed and the others go on. Throws only for problems
 * worth retrying; the whole batch then rolls back, and rows an earlier delivery
 * recorded are skipped next time.
 */
export async function processImportMessage(message: ImportMessage, options: ProcessOptions = {}): Promise<BatchOutcome | "unknown-import"> {
  const { envelope, importId } = message;
  const roleNow = options.roleNow ?? ((e: TenantEnvelope) => currentRole(env.AUTH_DB, e.orgId, e.userId));
  const outcome: BatchOutcome = { done: 0, failed: 0, refused: 0, skipped: 0 };
  return forTenant({ orgId: envelope.orgId }, async (db) => {
    // The import must exist in THIS company, started by THIS user, as THIS kind:
    // a forged or misrouted message touches nothing.
    const head = await db.query<{ started_by: string; kind: ImportKind; supplier_id: string | null }>(
      "SELECT started_by, kind, supplier_id FROM imports WHERE org_id = $1 AND import_id = $2",
      [envelope.orgId, importId],
    );
    const imp = head.rows[0];
    if (!imp || imp.started_by !== envelope.userId || imp.kind !== message.kind) return "unknown-import" as const;

    const already = await db.query<{ row_number: number }>("SELECT row_number FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = ANY($3::int[])", [
      envelope.orgId,
      importId,
      message.rows.map((r) => r.row),
    ]);
    const recorded = new Set(already.rows.map((r) => r.row_number));

    let stop: string | null = null;
    for (const { row, fields, problem } of message.rows) {
      if (recorded.has(row)) {
        outcome.skipped++;
        continue;
      }
      if (!stop) {
        const role = await roleNow(envelope);
        if (role === null) stop = "Import stopped: the person who started it is no longer a member of this company, so no more rows were written.";
        else if (IMPORT_ROLE[imp.kind] === "manager" && role !== "manager") stop = "Import stopped: the person who started it is no longer a manager, and only a manager can import a price list.";
      }
      if (stop) {
        await recordRow(db, envelope.orgId, importId, row, "refused", stop);
        outcome.refused++;
        continue;
      }
      if (problem) {
        await recordRow(db, envelope.orgId, importId, row, "failed", problem);
        outcome.failed++;
        continue;
      }
      await db.query("SAVEPOINT import_row");
      try {
        const what = await writeRow(db, envelope.orgId, imp, importId, row, envelope.userId, fields);
        await db.query("INSERT INTO import_rows (org_id, import_id, row_number, status, reason) VALUES ($1, $2, $3, 'done', $4)", [envelope.orgId, importId, row, short(what)]);
        await db.query("RELEASE SAVEPOINT import_row");
        outcome.done++;
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT import_row");
        if (error instanceof ToolProblem) {
          await recordRow(db, envelope.orgId, importId, row, "failed", error.message);
          outcome.failed++;
        } else if ((error as { code?: string }).code === "23505") {
          outcome.skipped++; // another delivery of this batch recorded the row first
        } else {
          throw error; // worth a retry: the whole batch rolls back
        }
      }
    }
    return outcome;
  });
}

const GAVE_UP = "Gave up after several retries: the database could not be reached. Import this row again.";
const UNREADABLE = "This row's batch could not be read by the importer, so the row was not imported. Import this row again.";
const NOT_QUEUED = "The import queue could not be reached, so this row was not imported. Import it again.";

/** Marks a dead batch's not-yet-recorded rows as failed, so the import can finish. */
export async function failDeadMessage(message: { envelope: TenantEnvelope; importId: string; rows: { row: number }[] }, reason: string = GAVE_UP): Promise<number> {
  return forTenant({ orgId: message.envelope.orgId }, async (db) => {
    const owner = await db.query<{ started_by: string }>("SELECT started_by FROM imports WHERE org_id = $1 AND import_id = $2", [message.envelope.orgId, message.importId]);
    if (owner.rows[0]?.started_by !== message.envelope.userId) return 0;
    let marked = 0;
    for (const { row } of message.rows) {
      const result = await db.query(
        "INSERT INTO import_rows (org_id, import_id, row_number, status, reason) VALUES ($1, $2, $3, 'failed', $4) ON CONFLICT DO NOTHING",
        [message.envelope.orgId, message.importId, row, reason],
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
      // Not retried: a malformed body stays malformed. Its rows (if they can be
      // read) are marked failed so the import still finishes.
      const rescued = salvage(message.body);
      try {
        const marked = rescued ? await failDeadMessage(rescued, UNREADABLE) : 0;
        console.error(JSON.stringify({ event: "import_message_rejected", id: message.id, importId: rescued?.importId, marked }));
        message.ack();
      } catch (error) {
        console.error(JSON.stringify({ event: "import_message_rejected_retry", id: message.id, error: errorCode(error) }));
        message.retry();
      }
      continue;
    }
    try {
      const outcome = await process(parsed);
      console.log(JSON.stringify({ event: "import_batch", org: parsed.envelope.orgId, requestId: parsed.envelope.requestId, importId: parsed.importId, outcome }));
      message.ack();
    } catch (error) {
      console.error(JSON.stringify({ event: "import_batch_retry", org: parsed.envelope.orgId, importId: parsed.importId, attempt: message.attempts, error: errorCode(error) }));
      message.retry();
    }
  }
}

/** The dead-letter queue's consumer: a batch that failed every retry. */
export async function consumeDeadImports(batch: MessageBatch<unknown>): Promise<void> {
  for (const message of batch.messages) {
    const parsed = parseImportMessage(message.body) ?? salvage(message.body);
    if (!parsed) {
      message.ack();
      continue;
    }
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
// get_import_status.

export const importStatusSchema = z.object({
  import_id: z.string(),
  kind: z.enum(IMPORT_KINDS),
  state: z.enum(["running", "finished", "stopped"]).describe("stopped: the starter lost the right to import, so the rest were refused."),
  total_rows: z.number().int(),
  rows_done: z.number().int(),
  rows_failed: z.number().int(),
  rows_refused: z.number().int(),
  rows_waiting: z.number().int(),
  problems: z.array(z.object({ row: z.number().int(), reason: z.string() })).describe("The first 10 failed or refused rows, with their reasons."),
  started_at: z.string(),
});
export type ImportStatus = z.infer<typeof importStatusSchema>;

/** One import of the caller's company, or null if there is none with that ID. */
export async function importStatus(ctx: Pick<TenantContext, "orgId">, importId: string): Promise<ImportStatus | null> {
  return forTenant(
    ctx,
    async (db) => {
      const head = await db.query<{ kind: ImportKind; total_rows: number; created_at: Date }>(
        "SELECT kind, total_rows, created_at FROM imports WHERE org_id = $1 AND import_id = $2",
        [ctx.orgId, importId],
      );
      if (!head.rows[0]) return null;
      const counts = await db.query<{ status: string; n: number }>("SELECT status, count(*)::int AS n FROM import_rows WHERE org_id = $1 AND import_id = $2 GROUP BY status", [
        ctx.orgId,
        importId,
      ]);
      const n = (s: string) => counts.rows.find((c) => c.status === s)?.n ?? 0;
      const problems = await db.query<{ row: number; reason: string }>(
        "SELECT row_number AS row, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status <> 'done' ORDER BY row_number LIMIT 10",
        [ctx.orgId, importId],
      );
      const total = head.rows[0].total_rows;
      const [done, failed, refused] = [n("done"), n("failed"), n("refused")];
      const waiting = total - done - failed - refused;
      return {
        import_id: importId,
        kind: head.rows[0].kind,
        state: refused > 0 ? "stopped" : waiting === 0 ? "finished" : "running",
        total_rows: total,
        rows_done: done,
        rows_failed: failed,
        rows_refused: refused,
        rows_waiting: waiting,
        problems: problems.rows,
        started_at: head.rows[0].created_at.toISOString(),
      };
    },
    { readOnly: true },
  );
}
