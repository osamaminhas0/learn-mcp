import { env } from "cloudflare:workers";
import { placementFromDatabase } from "./db";
import { tenantKey, type Placement } from "./tenant";

// Which database a company lives in, cached in Workers KV under
// "org:<orgId>:tenant". KV may be up to a minute stale, which is fine here:
// moving a company between tiers is a planned migration that ends by deleting
// this key (scripts/make-dedicated.ts), and the old database still answers
// correctly for its own company until then.

const TTL_SECONDS = 60; // KV's shortest allowed expiry

export async function placementOf(orgId: string): Promise<Placement> {
  const key = tenantKey({ orgId }, "tenant");
  const cached = await env.TENANT_KV.get<Placement>(key, "json");
  if (cached && (cached.tier === "shared" || cached.tier === "dedicated") && typeof cached.database === "string") return cached;
  const placement = await placementFromDatabase(orgId);
  await env.TENANT_KV.put(key, JSON.stringify(placement), { expirationTtl: TTL_SECONDS });
  return placement;
}
