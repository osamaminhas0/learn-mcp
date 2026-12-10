import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  consumeDeadImports,
  consumeImports,
  currentRole,
  messagesFor,
  parseCsv,
  parseImportMessage,
  prepareImport,
  processImportMessage,
  recordImport,
  type ImportMessage,
} from "../src/imports";
import { placementOf } from "../src/placement";
import { envelopeFor, type TenantContext } from "../src/tenant";
import { loadFixture, sqlAs } from "./db";
import { callTool, connect, db, uniqueEmail, type Connection } from "./helpers";

// Step 12: bulk imports through Cloudflare Queues.

const HEADER = "customer_email,order_date,product,quantity";
const goodRow = (n: number) => `asim@example.pk,2026-03-${String((n % 28) + 1).padStart(2, "0")},Tea,${(n % 5) + 1}`;

/** A MessageBatch like the runtime's, with ack/retry recorded, for driving the consumer directly. */
function fakeBatch(queue: string, bodies: unknown[]) {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack: vi.fn(), retry: vi.fn() }));
  return { batch: { queue, messages, ackAll: vi.fn(), retryAll: vi.fn() } as unknown as MessageBatch<unknown>, messages };
}

const ordersOf = async (orgId: string) =>
  (await sqlAs<{ n: number }>("owner", orgId, "SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]))[0].n;

describe("CSV checks in the producer", () => {
  it("reads quotes, commas inside quotes, CRLF and a trailing newline", () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n1,2,3\n')).toEqual([["a", "b, c", 'say "hi"'], ["1", "2", "3"]]);
  });

  it("refuses a wrong header, no rows, or too many rows", () => {
    expect(() => prepareImport("email,date,product,qty\nx,y,z,1")).toThrow(/first line must be exactly/);
    expect(() => prepareImport(HEADER + "\n")).toThrow(/no rows/);
    expect(() => prepareImport([HEADER, ...Array.from({ length: 501 }, (_, i) => goodRow(i))].join("\n"))).toThrow(/limit is 500/);
    expect(prepareImport(`${HEADER}\n${goodRow(1)}`)).toEqual([{ row: 1, fields: ["asim@example.pk", "2026-03-02", "Tea", "2"] }]);
  });

  it("splits rows into batches of 50, each with the tenant envelope", () => {
    const rows = prepareImport([HEADER, ...Array.from({ length: 120 }, (_, i) => goodRow(i))].join("\n"));
    const envelope = { orgId: "o", userId: "u", requestId: "r" };
    const messages = messagesFor(envelope, "00000000-0000-4000-8000-000000000001", rows);
    expect(messages.map((m) => m.rows.length)).toEqual([50, 50, 20]);
    for (const m of messages) expect(m.envelope).toEqual(envelope);
  });
});

describe("the queue consumer", () => {
  let ali: Connection;
  let ctx: TenantContext;

  /** Starts an import directly (no queue), so a test controls when each batch runs. */
  async function startImport(rows: string[], who: TenantContext = ctx) {
    const csvRows = prepareImport([HEADER, ...rows].join("\n"));
    const importId = crypto.randomUUID();
    await recordImport(who, importId, csvRows);
    return { importId, messages: messagesFor(envelopeFor(who), importId, csvRows) };
  }

  beforeAll(async () => {
    ali = await connect({ email: uniqueEmail("import"), name: "Import Ali", signUp: true });
    await loadFixture(ali.orgId);
    ctx = { orgId: ali.orgId, userId: ali.userId, role: "admin", requestId: "test", scopes: [], ...(await placementOf(ali.orgId)) };
  });

  it("imports good rows, records bad ones with a reason, and acks the message", async () => {
    const before = await ordersOf(ali.orgId);
    const { importId, messages } = await startImport([
      goodRow(1),
      "nobody@example.pk,2026-03-01,Tea,1",
      "asim@example.pk,2026-03-01,No Such Product,1",
      "asim@example.pk,31-03-2026,Tea,1",
      "asim@example.pk,2026-03-01,Tea,0",
      "asim@example.pk,2026-03-01,Tea",
      "bina@example.pk,2026-03-04,Rice,3",
    ]);
    const { batch, messages: delivered } = fakeBatch("learn-mcp-step-18-order-imports", messages);
    await consumeImports(batch);
    expect(delivered[0].ack).toHaveBeenCalled();
    expect(await ordersOf(ali.orgId)).toBe(before + 2);

    const status = (await callTool(ali.token, "get_import_status", { import_id: importId })).result;
    expect(status.structuredContent).toMatchObject({ state: "finished", total_rows: 7, rows_done: 2, rows_failed: 5, rows_waiting: 0 });
    const reasons = Object.fromEntries(status.structuredContent.failures.map((f: { row: number; reason: string }) => [f.row, f.reason]));
    expect(reasons[2]).toMatch(/No customer with that email/);
    expect(reasons[3]).toMatch(/No product named "No Such Product"/);
    expect(reasons[4]).toMatch(/order_date is not YYYY-MM-DD/);
    expect(reasons[5]).toMatch(/quantity must be at least 1/);
    expect(reasons[6]).toMatch(/expected 4 columns, found 3/);
    expect(status.content[0].text).toMatch(/finished\. 2 of 7 rows imported, 5 failed/);
  });

  // Three deliveries of 10 rows, two at once, with a membership check before each row
  // (authority at run time): slower than the 5 s default under a full suite's load.
  it("is idempotent: the same message delivered twice, even at once, creates each order once", { timeout: 20_000 }, async () => {
    const { importId, messages } = await startImport(Array.from({ length: 10 }, (_, i) => goodRow(i)));
    const before = await ordersOf(ali.orgId);
    await Promise.all([processImportMessage(messages[0]), processImportMessage(messages[0])]);
    await processImportMessage(messages[0]); // and a late retry
    expect(await ordersOf(ali.orgId)).toBe(before + 10);
    const [rows] = await sqlAs<{ n: number }>("owner", ali.orgId, "SELECT count(*)::int AS n FROM import_rows WHERE org_id = $1 AND import_id = $2", [ali.orgId, importId]);
    expect(rows.n).toBe(10);
    // Step 15 writes each order's event in the same transaction, so the racing
    // second delivery waits longer for the first one's row locks.
  }, 30_000);

  it("retries a message when the database fails, and drops one that isn't ours", async () => {
    const { messages } = await startImport([goodRow(1)]);
    const outage = fakeBatch("learn-mcp-step-18-order-imports", [messages[0]]);
    await consumeImports(outage.batch, async () => {
      throw Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
    });
    expect(outage.messages[0].retry).toHaveBeenCalled();
    expect(outage.messages[0].ack).not.toHaveBeenCalled();
    // A malformed message is acked and dropped: retrying can't fix it.
    const junk = fakeBatch("learn-mcp-step-18-order-imports", [{ hello: "world" }]);
    await consumeImports(junk.batch);
    expect(junk.messages[0].ack).toHaveBeenCalled();
    expect(junk.messages[0].retry).not.toHaveBeenCalled();
  });

  it("authority at run time: a user removed mid-import has the remaining batches refused, not written", async () => {
    const owner = await connect({ email: uniqueEmail("import-owner"), name: "Owner", signUp: true });
    await loadFixture(owner.orgId);
    const own = await connect({ email: uniqueEmail("import-member"), name: "Member", signUp: true });
    await db()
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID(), owner.orgId, own.userId, new Date().toISOString())
      .run();
    const member = await connect({ email: own.email, browser: own.browser, pickOrgId: owner.orgId });
    const memberCtx: TenantContext = { orgId: owner.orgId, userId: member.userId, role: "member", requestId: "t", scopes: [], ...(await placementOf(owner.orgId)) };

    const { importId, messages } = await startImport(Array.from({ length: 120 }, (_, i) => goodRow(i)), memberCtx);
    expect(messages).toHaveLength(3);
    const before = await ordersOf(owner.orgId);

    expect(await processImportMessage(messages[0])).toMatchObject({ done: 50 });
    // The admin removes the member while the import is still running.
    expect((await callTool(owner.token, "remove_member", { email: member.email })).result.isError).toBeFalsy();
    expect(await processImportMessage(messages[1])).toMatchObject({ done: 0, refused: 50 });
    expect(await processImportMessage(messages[2])).toMatchObject({ done: 0, refused: 20 });

    expect(await ordersOf(owner.orgId)).toBe(before + 50);
    const status = (await callTool(owner.token, "get_import_status", { import_id: importId })).result.structuredContent;
    expect(status).toMatchObject({ state: "stopped", rows_done: 50, rows_refused: 70, rows_waiting: 0 });
    expect(status.failure_reasons[0].reason).toMatch(/no longer a member of this company/);
  }, 60_000);

  it("a message can't write into another company: a forged envelope finds no import", async () => {
    const other = await connect({ email: uniqueEmail("import-other"), name: "Other", signUp: true });
    await loadFixture(other.orgId);
    const { messages } = await startImport([goodRow(1)]);
    // Ali's import, but the envelope says another company (and its admin).
    const forged: ImportMessage = { ...messages[0], envelope: { orgId: other.orgId, userId: other.userId, requestId: "x" } };
    const before = await ordersOf(other.orgId);
    expect(await processImportMessage(forged)).toBe("unknown-import");
    expect(await ordersOf(other.orgId)).toBe(before);
    // ...and Ali's import with someone else's user in the envelope is refused too.
    const wrongUser: ImportMessage = { ...messages[0], envelope: { ...messages[0].envelope, userId: other.userId } };
    expect(await processImportMessage(wrongUser)).toBe("unknown-import");
  });

  // Audit fix B: the producer accepted rows the consumer's message schema refused
  // (a 501-character field, more than 20 columns). The consumer then dropped the
  // WHOLE batch as "not ours", acked it, and the import stayed "running" forever.
  it("every message the producer builds is one the consumer accepts, whatever the rows hold", async () => {
    const { messages } = await startImport([`asim@example.pk,2026-03-01,${"x".repeat(501)},1`, Array.from({ length: 30 }, () => "a").join(","), goodRow(1)]);
    for (const m of messages) expect(parseImportMessage(JSON.parse(JSON.stringify(m)))).not.toBeNull();
  });

  it("a 501-character field fails only its own row; its valid neighbours import and the import finishes", async () => {
    const before = await ordersOf(ali.orgId);
    const { importId, messages } = await startImport([goodRow(1), `asim@example.pk,2026-03-01,${"x".repeat(501)},1`, goodRow(2)]);
    const { batch, messages: delivered } = fakeBatch("learn-mcp-step-18-order-imports", messages);
    await consumeImports(batch);
    expect(delivered[0].ack).toHaveBeenCalled();
    expect(await ordersOf(ali.orgId)).toBe(before + 2);
    const status = (await callTool(ali.token, "get_import_status", { import_id: importId })).result.structuredContent;
    expect(status).toMatchObject({ state: "finished", total_rows: 3, rows_done: 2, rows_failed: 1, rows_waiting: 0 });
    expect(status.failures).toEqual([{ row: 2, reason: expect.stringMatching(/longer than 500 characters/) }]);
  });

  it("a row with too many columns fails alone, with the real column count", async () => {
    const { importId, messages } = await startImport([goodRow(1), Array.from({ length: 30 }, () => "a").join(","), goodRow(2)]);
    await consumeImports(fakeBatch("learn-mcp-step-18-order-imports", messages).batch);
    const status = (await callTool(ali.token, "get_import_status", { import_id: importId })).result.structuredContent;
    expect(status).toMatchObject({ state: "finished", rows_done: 2, rows_failed: 1, rows_waiting: 0 });
    expect(status.failures[0]).toEqual({ row: 2, reason: "expected 4 columns, found 30" });
  });

  it("a batch of ours whose rows can't be read is not dropped silently: its rows are marked failed and the import finishes", async () => {
    const { importId, messages } = await startImport([goodRow(1), goodRow(2)]);
    const broken = { ...messages[0], rows: messages[0].rows.map((r) => ({ row: r.row, fields: [42] })) };
    const { batch, messages: delivered } = fakeBatch("learn-mcp-step-18-order-imports", [broken]);
    await consumeImports(batch);
    expect(delivered[0].ack).toHaveBeenCalled();
    const status = (await callTool(ali.token, "get_import_status", { import_id: importId })).result.structuredContent;
    expect(status).toMatchObject({ state: "finished", rows_done: 0, rows_failed: 2, rows_waiting: 0 });
    expect(status.failures[0].reason).toMatch(/could not be read/);
  });

  // Audit fix C: the member's role was read once per BATCH, so a removal during a
  // 50-row batch let the rest of that batch run on stale authority.
  it("authority before EACH row: a member removed after the first row of a batch has the batch's later rows refused", async () => {
    const owner = await connect({ email: uniqueEmail("import-owner2"), name: "Owner", signUp: true });
    await loadFixture(owner.orgId);
    const own = await connect({ email: uniqueEmail("import-member2"), name: "Member", signUp: true });
    await db()
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID(), owner.orgId, own.userId, new Date().toISOString())
      .run();
    const memberCtx: TenantContext = { orgId: owner.orgId, userId: own.userId, role: "member", requestId: "t", scopes: [], ...(await placementOf(owner.orgId)) };
    const { importId, messages } = await startImport(Array.from({ length: 5 }, (_, i) => goodRow(i)), memberCtx);
    const before = await ordersOf(owner.orgId);

    // A deterministic pause: the removal lands right after the first row's check.
    let checks = 0;
    const outcome = await processImportMessage(messages[0], {
      roleNow: async (envelope) => {
        checks++;
        if (checks === 2) await db().prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(own.userId, owner.orgId).run();
        return currentRole(envelope);
      },
    });
    expect(outcome).toMatchObject({ done: 1, refused: 4 });
    expect(await ordersOf(owner.orgId)).toBe(before + 1);
    const status = (await callTool(owner.token, "get_import_status", { import_id: importId })).result.structuredContent;
    expect(status).toMatchObject({ state: "stopped", rows_done: 1, rows_refused: 4, rows_waiting: 0 });
  }, 60_000);

  it("a demotion mid-batch does not stop an import: any current member may create orders", async () => {
    const owner = await connect({ email: uniqueEmail("import-owner3"), name: "Owner", signUp: true });
    await loadFixture(owner.orgId);
    const own = await connect({ email: uniqueEmail("import-admin3"), name: "Second admin", signUp: true });
    await db()
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)")
      .bind(crypto.randomUUID(), owner.orgId, own.userId, new Date().toISOString())
      .run();
    const adminCtx: TenantContext = { orgId: owner.orgId, userId: own.userId, role: "admin", requestId: "t", scopes: [], ...(await placementOf(owner.orgId)) };
    const { messages } = await startImport(Array.from({ length: 4 }, (_, i) => goodRow(i)), adminCtx);
    let checks = 0;
    const outcome = await processImportMessage(messages[0], {
      roleNow: async (envelope) => {
        checks++;
        if (checks === 2) await db().prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(own.userId, owner.orgId).run();
        return currentRole(envelope);
      },
    });
    expect(outcome).toMatchObject({ done: 4, refused: 0 });
    expect(checks).toBe(4);
  }, 60_000);

  it("the dead-letter consumer marks a dead message's rows failed, so the import finishes", async () => {
    const { importId, messages } = await startImport([goodRow(1), goodRow(2)]);
    const { batch, messages: delivered } = fakeBatch("learn-mcp-step-18-order-imports-dlq", messages);
    await consumeDeadImports(batch);
    expect(delivered[0].ack).toHaveBeenCalled();
    const status = (await callTool(ali.token, "get_import_status", { import_id: importId })).result.structuredContent;
    expect(status).toMatchObject({ state: "finished", rows_done: 0, rows_failed: 2 });
    expect(status.failures[0].reason).toMatch(/Gave up after several retries/);
  });
});

describe("the tools, end to end through the real queue", () => {
  it("bulk_import_orders returns an import ID at once, and the consumer finishes it", async () => {
    const sara = await connect({ email: uniqueEmail("import-e2e"), name: "Sara", signUp: true });
    await loadFixture(sara.orgId);
    const csv = [HEADER, ...Array.from({ length: 60 }, (_, i) => goodRow(i)), "nobody@example.pk,2026-03-01,Tea,1"].join("\n");
    const started = await callTool(sara.token, "bulk_import_orders", { csv });
    expect(started.result.structuredContent).toMatchObject({ rows: 61, batches: 2 });
    const importId = started.result.structuredContent.import_id;

    let status: { state: string; rows_done: number; rows_failed: number } | undefined;
    await vi.waitFor(
      async () => {
        status = (await callTool(sara.token, "get_import_status", { import_id: importId })).result.structuredContent;
        expect(status!.state).toBe("finished");
      },
      { timeout: 50_000, interval: 500 },
    );
    expect(status).toMatchObject({ rows_done: 60, rows_failed: 1 });
  }, 60_000);

  it("a bad header is refused before anything is queued, and another company's import is invisible", async () => {
    const a = await connect({ email: uniqueEmail("import-a"), name: "A", signUp: true });
    const refused = await callTool(a.token, "bulk_import_orders", { csv: "email,qty\nx,1" });
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0].text).toMatch(/first line must be exactly/);
    // The demo company's import (migration 0010) is not A's.
    const peek = await callTool(a.token, "get_import_status", { import_id: "00000000-0000-4000-8000-00000000d3e0" });
    expect(peek.result.isError).toBe(true);
    expect(peek.result.content[0].text).toMatch(/No import with that ID in your company/);
  });
});
