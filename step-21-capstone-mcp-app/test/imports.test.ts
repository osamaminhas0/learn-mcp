import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  consumeDeadImports,
  consumeImports,
  messagesFor,
  parseCsv,
  prepareImport,
  processImportMessage,
  startImport,
  type ImportKind,
  type ImportMessage,
} from "../src/imports";
import { forTenant } from "../src/db";
import { loadFixture, sqlAs } from "./db";
import { callTool, connect, db, uniqueEmail, type Connection } from "./helpers";

// CSV imports through Cloudflare Queues (src/imports.ts). Most tests drive the
// consumer directly with the batches the producer would send, so each test
// controls when a batch runs; one runs end to end through the real queue.

vi.setConfig({ testTimeout: 60_000 });

/** A MessageBatch like the runtime's, with ack and retry recorded. */
function fakeBatch(queue: string, bodies: unknown[]) {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack: vi.fn(), retry: vi.fn() }));
  return { batch: { queue, messages, ackAll: vi.fn(), retryAll: vi.fn() } as unknown as MessageBatch<unknown>, messages };
}

const onHand = async (c: Connection, sku: string) =>
  (await sqlAs<{ on_hand: number }>("owner", c.orgId, "SELECT on_hand FROM stock_on_hand WHERE org_id = $1 AND sku = $2", [c.orgId, sku]))[0].on_hand;

const price = async (c: Connection, sku: string) =>
  Number(
    (
      await sqlAs<{ unit_price: string }>(
        "owner",
        c.orgId,
        `SELECT sp.unit_price FROM supplier_prices sp JOIN products p ON p.org_id = sp.org_id AND p.id = sp.product_id
          WHERE sp.org_id = $1 AND p.sku = $2 ORDER BY sp.valid_from DESC, sp.id DESC LIMIT 1`,
        [c.orgId, sku],
      )
    )[0].unit_price,
  );

const status = async (c: Connection, importId: string) => (await callTool(c.token, "get_import_status", { import_id: importId })).result.structuredContent;

/** A member who isn't a manager, in the manager's company. */
async function staffOf(manager: Connection, prefix: string): Promise<Connection> {
  const own = await connect({ email: uniqueEmail(prefix), name: "Import Staff", signUp: true });
  await db()
    .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), manager.orgId, own.userId, new Date().toISOString())
    .run();
  return connect({ email: own.email, browser: own.browser, pickOrgId: manager.orgId });
}

/** Records an import the way import_csv does, without sending it: the test runs each batch itself. */
async function recordOnly(c: Connection, kind: ImportKind, csv: string, supplierEmail?: string): Promise<ImportMessage[]> {
  const rows = prepareImport(kind, csv);
  const importId = crypto.randomUUID();
  const messages = messagesFor({ orgId: c.orgId, userId: c.userId, requestId: "test" }, importId, kind, rows);
  await forTenant({ orgId: c.orgId }, (pg) =>
    pg.query(
      `INSERT INTO imports (org_id, import_id, kind, supplier_id, started_by, total_rows, batches)
       VALUES ($1, $2, $3, (SELECT id FROM suppliers WHERE org_id = $1 AND email = $6), $4, $5, $7)`,
      [c.orgId, importId, kind, c.userId, rows.length, supplierEmail ?? null, messages.length],
    ),
  );
  return messages;
}

describe("CSV checks in the producer", () => {
  it("reads quotes, commas inside quotes, CRLF and a trailing newline", () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n1,2,3\n')).toEqual([["a", "b, c", 'say "hi"'], ["1", "2", "3"]]);
  });

  it("refuses a wrong header, no rows, or too many rows, and batches by 50", () => {
    expect(() => prepareImport("stock_count", "sku,qty\nRICE-5KG,1")).toThrow(/first line must be exactly: sku,counted/);
    expect(() => prepareImport("price_list", "sku,counted\nRICE-5KG,1")).toThrow(/sku,unit_price/);
    expect(() => prepareImport("stock_count", "sku,counted\n")).toThrow(/no rows/);
    expect(() => prepareImport("stock_count", ["sku,counted", ...Array.from({ length: 501 }, () => "RICE-5KG,1")].join("\n"))).toThrow(/limit is 500/);
    const rows = prepareImport("stock_count", ["sku,counted", ...Array.from({ length: 120 }, () => "RICE-5KG,1")].join("\n"));
    const envelope = { orgId: "o", userId: "u", requestId: "r" };
    const messages = messagesFor(envelope, "00000000-0000-4000-8000-000000000001", "stock_count", rows);
    expect(messages.map((m) => m.rows.length)).toEqual([50, 50, 20]);
    for (const m of messages) expect(m.envelope).toEqual(envelope);
  });
});

describe("the queue consumer", () => {
  let manager: Connection;

  beforeAll(async () => {
    manager = await connect({ email: uniqueEmail("imp-manager"), name: "Import Manager", signUp: true });
    await loadFixture(manager.orgId);
  });

  it("a stock count records each difference, skips bad rows with a reason, and a redelivery changes nothing", async () => {
    const [message] = await recordOnly(manager, "stock_count", ["sku,counted", "RICE-5KG,30", "TEA-500,60", "NOPE-1,5", "OIL-1L,-3", "OIL-1L"].join("\n"));
    expect(await processImportMessage(message)).toEqual({ done: 2, failed: 3, refused: 0, skipped: 0 });
    expect(await onHand(manager, "RICE-5KG")).toBe(30);
    expect(await onHand(manager, "TEA-500")).toBe(60);
    expect(await onHand(manager, "OIL-1L")).toBe(12);

    const s = await status(manager, message.importId);
    expect(s).toMatchObject({ kind: "stock_count", state: "finished", rows_done: 2, rows_failed: 3, rows_waiting: 0 });
    expect(s.problems).toEqual([
      { row: 3, reason: "there is no product with SKU NOPE-1" },
      { row: 4, reason: "counted must be a whole number from 0 to 9999999" },
      { row: 5, reason: "expected 2 columns, found 1" },
    ]);

    // At-least-once delivery: the same batch again adds nothing.
    expect(await processImportMessage(message)).toEqual({ done: 0, failed: 0, refused: 0, skipped: 5 });
    expect(await onHand(manager, "RICE-5KG")).toBe(30);
  });

  it("a price list makes each price the supplier's current one, and an unchanged price adds no row", async () => {
    const [message] = await recordOnly(manager, "price_list", ["sku,unit_price", "RICE-5KG,1199.50", "OIL-1L,580", "TEA-500,abc"].join("\n"), "orders@karachi-grains.example");
    expect(await processImportMessage(message)).toEqual({ done: 2, failed: 1, refused: 0, skipped: 0 });
    expect(await price(manager, "RICE-5KG")).toBe(1199.5);
    const oilRows = await sqlAs<{ n: number }>(
      "owner",
      manager.orgId,
      "SELECT count(*)::int AS n FROM supplier_prices sp JOIN products p ON p.org_id = sp.org_id AND p.id = sp.product_id WHERE sp.org_id = $1 AND p.sku = 'OIL-1L'",
      [manager.orgId],
    );
    expect(oilRows[0].n).toBe(1);
    // A new PO is priced at the imported price.
    const po = await callTool(manager.token, "create_purchase_order", { supplier: "Karachi Grains", lines: [{ sku: "RICE-5KG", quantity: 2 }] });
    expect(po.result.structuredContent.po.total).toBe(2399);
  });

  it("an unexpected error retries the batch; a malformed message is not retried but its rows are marked failed", async () => {
    const [message] = await recordOnly(manager, "stock_count", "sku,counted\nTEA-500,61");
    const outage = fakeBatch("learn-mcp-step-21-imports", [message]);
    await consumeImports(outage.batch, async () => {
      throw new Error("connection refused");
    });
    expect(outage.messages[0].retry).toHaveBeenCalledOnce();
    expect(outage.messages[0].ack).not.toHaveBeenCalled();

    const broken = fakeBatch("learn-mcp-step-21-imports", [{ ...message, kind: "no-such-kind" }]);
    await consumeImports(broken.batch);
    expect(broken.messages[0].ack).toHaveBeenCalledOnce();
    expect(await status(manager, message.importId)).toMatchObject({ state: "finished", rows_failed: 1 });
    expect(await onHand(manager, "TEA-500")).toBe(60);
  });

  it("the dead-letter queue marks a batch that failed every retry, so the import finishes", async () => {
    const [message] = await recordOnly(manager, "stock_count", "sku,counted\nRICE-5KG,1\nTEA-500,2");
    const dead = fakeBatch("learn-mcp-step-21-imports-dlq", [message]);
    await consumeDeadImports(dead.batch);
    expect(dead.messages[0].ack).toHaveBeenCalledOnce();
    const s = await status(manager, message.importId);
    expect(s).toMatchObject({ state: "finished", rows_done: 0, rows_failed: 2 });
    expect(s.problems[0].reason).toMatch(/Gave up after several retries/);
  });

  it("a message naming another person's import touches nothing", async () => {
    const [message] = await recordOnly(manager, "stock_count", "sku,counted\nRICE-5KG,999");
    const forged = { ...message, envelope: { ...message.envelope, userId: "someone-else" } };
    expect(await processImportMessage(forged)).toBe("unknown-import");
    expect(await onHand(manager, "RICE-5KG")).not.toBe(999);
  });
});

// Authority at run time: the role is re-read before EACH row's write.
describe("authority at run time", () => {
  it("a member removed mid-batch: the rows after the removal are refused", async () => {
    const m = await connect({ email: uniqueEmail("imp-removed"), name: "Removed", signUp: true });
    await loadFixture(m.orgId);
    const staff = await staffOf(m, "imp-removed-staff");
    const [message] = await recordOnly(staff, "stock_count", "sku,counted\nRICE-5KG,8\nTEA-500,59\nOIL-1L,11");
    let calls = 0;
    const outcome = await processImportMessage(message, {
      roleNow: async () => (++calls === 1 ? "staff" : null), // removed after the first row
    });
    expect(outcome).toEqual({ done: 1, failed: 0, refused: 2, skipped: 0 });
    expect(await onHand(m, "RICE-5KG")).toBe(8);
    expect(await onHand(m, "TEA-500")).toBe(60);
    const s = await status(m, message.importId);
    expect(s.state).toBe("stopped");
    expect(s.problems[0].reason).toMatch(/no longer a member/);
  });

  it("a manager demoted mid-run: the price list's remaining rows are refused, read from D1", async () => {
    const m = await connect({ email: uniqueEmail("imp-demoted"), name: "Demoted", signUp: true });
    await loadFixture(m.orgId);
    const [first, second] = await recordOnly(
      m,
      "price_list",
      ["sku,unit_price", ...Array.from({ length: 50 }, () => "RICE-5KG,1150"), "OIL-1L,999"].join("\n"),
      "orders@karachi-grains.example",
    );
    expect(await processImportMessage(first)).toMatchObject({ done: 50 });
    await db().prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(m.userId, m.orgId).run();
    expect(await processImportMessage(second)).toEqual({ done: 0, failed: 0, refused: 1, skipped: 0 });
    expect(await price(m, "OIL-1L")).toBe(580);
    const reason = await sqlAs<{ reason: string }>("owner", m.orgId, "SELECT reason FROM import_rows WHERE org_id = $1 AND status = 'refused'", [m.orgId]);
    expect(reason[0].reason).toMatch(/no longer a manager/);
  });

  it("staff can import a stock count but not a price list", async () => {
    const m = await connect({ email: uniqueEmail("imp-roles"), name: "Roles", signUp: true });
    await loadFixture(m.orgId);
    const staff = await staffOf(m, "imp-roles-staff");
    const refused = await callTool(staff.token, "import_csv", { kind: "price_list", supplier: "Karachi Grains", csv: "sku,unit_price\nRICE-5KG,1" });
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0].text).toMatch(/Forbidden \(403\)/);
    const noSupplier = await callTool(m.token, "import_csv", { kind: "price_list", csv: "sku,unit_price\nRICE-5KG,1" });
    expect(noSupplier.result.content[0].text).toMatch(/needs the supplier/);
  });
});

describe("when the queue can't be reached", () => {
  it("the import is closed with every row failed, stock is unchanged, and the caller is told nothing was imported", async () => {
    const manager = await connect({ email: uniqueEmail("imp-noqueue"), name: "Import Manager", signUp: true });
    await loadFixture(manager.orgId);
    const ctx = { orgId: manager.orgId, userId: manager.userId, role: "manager" as const };
    const failing = { sendBatch: async () => Promise.reject(new Error("queue unavailable")) };
    let message = "";
    try {
      await startImport(ctx, { kind: "stock_count", csv: "sku,counted\nRICE-5KG,30\nTEA-500,61" }, { ...ctx, requestId: "test" }, failing);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^Nothing was imported: the import queue could not be reached/);
    const importId = message.match(/import ([0-9a-f-]{36})/)?.[1];
    expect(importId).toBeTruthy();
    const s = await status(manager, importId!);
    expect(s).toMatchObject({ state: "finished", total_rows: 2, rows_done: 0, rows_failed: 2, rows_waiting: 0 });
    expect(await onHand(manager, "RICE-5KG")).toBe(7);
  });
});

describe("end to end through the real queue", () => {
  it("import_csv returns an import ID at once, and the consumer finishes it", async () => {
    const m = await connect({ email: uniqueEmail("imp-e2e"), name: "E2E", signUp: true });
    await loadFixture(m.orgId);
    const csv = ["sku,counted", ...Array.from({ length: 59 }, (_, i) => `TEA-500,${60 + i}`), "NOPE-1,1"].join("\n");
    const started = await callTool(m.token, "import_csv", { kind: "stock_count", csv });
    expect(started.result.structuredContent).toMatchObject({ rows: 60, batches: 2 });
    let s: { state: string; rows_done: number; rows_failed: number } | undefined;
    await vi.waitFor(
      async () => {
        s = await status(m, started.result.structuredContent.import_id);
        expect(s!.state).toBe("finished");
      },
      { timeout: 50_000, interval: 500 },
    );
    expect(s).toMatchObject({ rows_done: 59, rows_failed: 1 });
  });

  it("another company's import is invisible, exactly like a missing one", async () => {
    const a = await connect({ email: uniqueEmail("imp-other"), name: "Other", signUp: true });
    const demo = await callTool(a.token, "get_import_status", { import_id: "00000000-0000-4000-8000-00000000d3e0" });
    const none = await callTool(a.token, "get_import_status", { import_id: "00000000-0000-4000-8000-000000000000" });
    expect(demo.result.isError).toBe(true);
    expect(demo.result.content[0].text.replace("d3e0", "0000")).toBe(none.result.content[0].text);
    expect(env.IMPORT_QUEUE).toBeDefined();
  });
});
