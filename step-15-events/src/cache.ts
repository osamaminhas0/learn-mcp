import { env } from "cloudflare:workers";

// Writes to the Workers KV cache, best effort.
//
// KV here is only a cache in front of the source of truth (D1 for a company's
// placement, Neon for its settings). A write can fail for reasons that have
// nothing to do with the request: the free plan's daily limit of KV writes, a
// rate limit on one key, a short KV outage. On 2026-12-12 the daily limit ran out
// and every /mcp request failed with a 500, although the answer was already read
// from the database: Claude signed in, but could not finish connecting. So a failed cache write is logged and the
// request goes on with the value it already has.
//
// Reads stay correct without the write: the next request misses the cache and
// reads the database again. A failed delete after an update leaves the old value
// cached until its expiry, so callers that just changed something return the
// fresh value they read themselves rather than reading it back from the cache.

/** Which cache a write was for: a log field, never the key (it holds the company ID). */
export type CacheName = "tenant" | "settings";

function logFailure(cache: CacheName, op: "put" | "delete", error: unknown): void {
  console.warn(JSON.stringify({ event: "kv_cache_write_failed", cache, op, errorType: error instanceof Error ? error.name : typeof error }));
}

export async function cachePut(cache: CacheName, key: string, value: unknown, ttlSeconds: number): Promise<boolean> {
  try {
    await env.TENANT_KV.put(key, JSON.stringify(value), { expirationTtl: ttlSeconds });
    return true;
  } catch (error) {
    logFailure(cache, "put", error);
    return false;
  }
}

export async function cacheDelete(cache: CacheName, key: string): Promise<boolean> {
  try {
    await env.TENANT_KV.delete(key);
    return true;
  } catch (error) {
    logFailure(cache, "delete", error);
    return false;
  }
}
