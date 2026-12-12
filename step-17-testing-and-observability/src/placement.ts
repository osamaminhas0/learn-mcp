import { env } from "cloudflare:workers";
import { cachePut } from "./cache";
import { placementFromDatabase } from "./db";
import { tenantKey, type Placement } from "./tenant";

// Which database a company lives in, cached in Workers KV under
// "org:<orgId>:tenant". KV may be up to five minutes stale, which is fine here:
// moving a company between tiers is a planned migration that ends by deleting
// this key (scripts/make-dedicated.ts), and the old database still answers
// correctly for its own company until then.

// Five minutes (it was KV's shortest, 60 seconds). Every miss is one KV write, and
// the free plan allows 1,000 writes a day for the whole account. The event relay
// (src/events.ts) read every company's placement once a minute at the time, so at 60
// seconds each company alone could use 1,440. A tier move deletes the key anyway.
const TTL_SECONDS = 300;

export async function placementOf(orgId: string): Promise<Placement> {
  const key = tenantKey({ orgId }, "tenant");
  const cached = await env.TENANT_KV.get<Placement>(key, "json");
  if (cached && (cached.tier === "shared" || cached.tier === "dedicated") && typeof cached.database === "string") return cached;
  const placement = await placementFromDatabase(orgId);
  await cachePut("tenant", key, placement, TTL_SECONDS); // best effort: see src/cache.ts
  return placement;
}
