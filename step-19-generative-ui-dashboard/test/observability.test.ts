import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { toolCallLog, type ToolCallLog } from "../src/log";
import { errorName, traced } from "../src/trace";
import { loadFixture } from "./db";
import { env, exports } from "cloudflare:workers";
import { RELEASE } from "../src/release";
import { BASE, callToolOnce, connect, uniqueEmail, type Connection } from "./helpers";

// Step 17: what the server tells US about each call. A structured log line per
// tool call with exactly the agreed fields and nothing private, and spans that
// never change what a tool returns or throws. Run inside the Workers runtime on
// real calls over MCP, not on a mocked logger.

vi.setConfig({ testTimeout: 60_000 });

let user: Connection;

beforeAll(async () => {
  user = await connect({ email: uniqueEmail("observer"), name: "Observer", signUp: true });
  await loadFixture(user.orgId);
});

afterEach(() => vi.restoreAllMocks());

/** Runs `work` and returns every tool_call line it logged, parsed. */
async function toolCallLines(work: () => Promise<unknown>): Promise<{ parsed: ToolCallLog[]; raw: string[] }> {
  const raw: string[] = [];
  const capture = (...args: unknown[]) => void raw.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  await work();
  const parsed = raw
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as { event?: string })
    .filter((line): line is ToolCallLog => line.event === "tool_call");
  return { parsed, raw };
}

describe("structured logs: one line per tool call", () => {
  it("a read logs exactly the agreed fields, with the opaque company and user IDs", async () => {
    const { parsed } = await toolCallLines(() => callToolOnce(user.token, "list_orders", { limit: 3 }));
    expect(parsed).toHaveLength(1);
    const line = parsed[0];
    expect(Object.keys(line).sort()).toEqual(["errorType", "event", "kind", "ms", "org", "outcome", "release", "requestId", "tier", "tool", "user", "version"]);
    expect(line).toMatchObject({ event: "tool_call", org: user.orgId, user: user.userId, tier: "shared", tool: "list_orders", kind: "read", outcome: "ok", errorType: null });
    expect(line.requestId).toMatch(/\S{8,}/);
    expect(line.ms).toBeGreaterThanOrEqual(0);
  });

  it("a failing call names its class of failure, and a write is logged as a write", async () => {
    const { parsed } = await toolCallLines(() =>
      callToolOnce(user.token, "create_order", { customer_email: "nobody-here@example.pk", lines: [{ product: "Black Tea 950g", quantity: 1 }] }),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ tool: "create_order", kind: "write", outcome: "error", errorType: "error" });
  });

  it("never logs the arguments, the results, the email or the token", async () => {
    const secretish = "probe-customer-7731@example.pk";
    const { raw } = await toolCallLines(async () => {
      await callToolOnce(user.token, "list_orders", { customer: secretish, limit: 2 });
      await callToolOnce(user.token, "create_order", { customer_email: secretish, lines: [{ product: "Sella Rice 10kg", quantity: 2 }] });
      await callToolOnce(user.token, "get_sales_summary", { group_by: "customer" });
    });
    const everything = raw.join("\n");
    expect(raw.length).toBeGreaterThanOrEqual(3);
    for (const forbidden of [secretish, user.email, user.token, "Sella Rice", "Lahore Mart"]) expect(everything).not.toContain(forbidden);
  });

  it("toolCallLog keeps errorType null on success and defaults it to the outcome otherwise", () => {
    const ctx = { orgId: "org-1", userId: "user-1", requestId: "req-1", tier: "shared" as const };
    expect(toolCallLog(ctx, "t", "read", "ok", 5, "ignored").errorType).toBeNull();
    expect(toolCallLog(ctx, "t", "write", "rate_limited", 5).errorType).toBe("rate_limited");
    expect(toolCallLog(ctx, "t", "write", "threw", 5, "sqlstate_40001").errorType).toBe("sqlstate_40001");
  });
});

describe("spans never change what the work returns or throws", () => {
  it("returns the work's value", async () => {
    await expect(traced("test.span", { a: 1 }, async () => 42)).resolves.toBe(42);
  });

  it("re-throws the work's own error, unchanged", async () => {
    const boom = new RangeError("row value that must not be logged");
    await expect(traced("test.span", {}, async () => Promise.reject(boom))).rejects.toBe(boom);
  });

  it("errorName gives a class, never a message", () => {
    expect(errorName(Object.assign(new Error("Key (email)=(a@b.pk) exists"), { code: "23505" }))).toBe("sqlstate_23505");
    expect(errorName(new TypeError("customer Lahore Mart"))).toBe("TypeError");
    expect(errorName("just a string")).toBe("string");
  });
});

// Step 18: which build answered. After a release or a rollback, the header (and the
// release/version fields of every tool_call line) show which one is serving.
describe("release identity", () => {
  it("every response names the release and Worker version that served it", async () => {
    for (const [path, init] of [["/mcp", { method: "POST" }], ["/.well-known/oauth-protected-resource/mcp", {}], ["/nowhere", {}]] as const) {
      const response = await exports.default.fetch(`${BASE}${path}`, init);
      expect(response.headers.get("X-Stockroom-Release"), path).toBe(`${RELEASE}; version=${env.CF_VERSION_METADATA.id}`);
    }
  });

  it("the release is a semantic version", () => {
    expect(RELEASE).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
