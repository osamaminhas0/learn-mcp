import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import { loadFixture } from "./db";
import { callToolOnce, connect, uniqueEmail, type Connection } from "./helpers";
import { tenantKey } from "../src/tenant";

// Regression: on 2026-12-12 the account ran out of the free plan's daily KV writes.
// The tenant cache write threw, so every /mcp request would answer 500 although the
// sign-in worked (found on step 15, which had the same code). The cache is only a cache: with every KV write failing, tools must still
// answer from the database, and the failure must be logged without the key.

vi.setConfig({ testTimeout: 60_000 });

let user: Connection;

beforeAll(async () => {
  user = await connect({ email: uniqueEmail("kv-limit"), name: "KV limit", signUp: true });
  await loadFixture(user.orgId);
});

afterEach(() => vi.restoreAllMocks());

function failKvWrites(): string[] {
  const lines: string[] = [];
  const limit = () => Promise.reject(new Error("KV put() limit exceeded for the day."));
  vi.spyOn(env.TENANT_KV, "put").mockImplementation(limit);
  vi.spyOn(env.TENANT_KV, "delete").mockImplementation(limit);
  vi.spyOn(console, "warn").mockImplementation((line: unknown) => void lines.push(String(line)));
  return lines;
}

describe("the KV cache is best effort", () => {
  it("tools still answer from the database when every KV write fails", async () => {
    // Start from a cache miss, so both caches have to be written.
    await env.TENANT_KV.delete(tenantKey({ orgId: user.orgId }, "tenant"));
    await env.TENANT_KV.delete(tenantKey({ orgId: user.orgId }, "settings"));
    const warnings = failKvWrites();

    const orders = await callToolOnce(user.token, "list_orders", {});
    expect(orders.error).toBeUndefined();
    expect(orders.result?.isError).not.toBe(true);
    expect((orders.result?.structuredContent as { orders: unknown[] }).orders.length).toBeGreaterThan(0);

    const settings = await callToolOnce(user.token, "get_company_settings", {});
    expect(settings.error).toBeUndefined();
    expect(settings.result?.isError).not.toBe(true);

    const failures = warnings.filter((l) => l.includes("kv_cache_write_failed")).map((l) => JSON.parse(l) as Record<string, unknown>);
    // Each call misses the cache again (nothing could be written), so "tenant" fails per call.
    expect([...new Set(failures.map((f) => f.cache))].sort()).toEqual(["settings", "tenant"]);
    // The key holds the company ID; the log line names only the cache.
    for (const line of warnings) expect(line).not.toContain(user.orgId);
  });
});
