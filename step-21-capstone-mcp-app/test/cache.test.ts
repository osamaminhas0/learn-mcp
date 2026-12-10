import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import { loadFixture } from "./db";
import { callToolOnce, connect, uniqueEmail, type Connection } from "./helpers";
import { tenantKey } from "../src/tenant";

// Step 18 regression: on 2026-12-09 production ran out of the free plan's daily
// KV writes, and every tool call failed with a 500 because a cache write threw. The cache is only a cache: with every KV write failing, tools must still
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
    // Start from a cache miss, so the cache has to be written.
    await env.TENANT_KV.delete(tenantKey({ orgId: user.orgId }, "settings"));
    const warnings = failKvWrites();

    const settings = await callToolOnce(user.token, "get_company_settings", {});
    expect(settings.error).toBeUndefined();
    expect(settings.result?.isError).not.toBe(true);

    const failures = warnings.filter((l) => l.includes("kv_cache_write_failed")).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect([...new Set(failures.map((f) => f.cache))]).toEqual(["settings"]);
    // A second call misses the cache again (nothing could be written) and still answers.
    const again = await callToolOnce(user.token, "get_company_settings", {});
    expect(again.result?.isError).not.toBe(true);
    // The key holds the company ID; the log line names only the cache.
    for (const line of warnings) expect(line).not.toContain(user.orgId);
  });
});
