import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

// UserState: ONE Durable Object per signed-in user per company, named
// "org:<orgId>:user:<userId>" by the tenant helper from the VERIFIED tenant
// context, never from tool input. In Stockroom Inventory it holds only the
// per-user rate-limit windows (steps 11 and 16), a security control: a stolen or
// runaway connection can't flood the database or the audit log.
//
// "Consistent per-user state" is NOT one of Inventory's extras: a purchase order
// is created in one call from the reorder form, so no draft spans messages.
// The rate limiter stays because a limit needs a counter that two simultaneous
// calls can't both pass, and a Durable Object runs one request at a time (its
// input gate): two calls can never both see 19 hits and both pass.

/** At most this many write-tool calls per user per company... */
export const RATE_LIMIT = 20;
/** At most this many read-tool calls per user per company in the same window. */
export const READ_RATE_LIMIT = 120;
/** ...in any window this long (a sliding window, not a fixed minute). */
export const RATE_WINDOW_MS = 60_000;

export type RateResult = { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number };

export class UserState extends DurableObject<Env> {
  /**
   * Records one tool call, if the window has room. Writes and reads have separate
   * windows, so a burst of reads never blocks a change.
   */
  async hit(now = Date.now(), kind: "read" | "write" = "write"): Promise<RateResult> {
    const key = kind === "write" ? "rate" : "rate:read";
    const limit = kind === "write" ? RATE_LIMIT : READ_RATE_LIMIT;
    const recent = ((await this.ctx.storage.get<number[]>(key)) ?? []).filter((t) => t > now - RATE_WINDOW_MS);
    if (recent.length >= limit) {
      await this.ctx.storage.put(key, recent);
      // The oldest hit in the window leaves it first; then one call fits again.
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + RATE_WINDOW_MS - now) / 1000)) };
    }
    recent.push(now);
    await this.ctx.storage.put(key, recent);
    // An idle object cleans up after itself: the alarm deletes the windows once
    // they are surely empty, so a user who never comes back leaves nothing stored.
    await this.ctx.storage.setAlarm(now + RATE_WINDOW_MS + 1000);
    return { allowed: true, remaining: limit - recent.length };
  }

  /** Runs after a quiet minute: every window is empty by then. */
  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

/** The caller's own object. The name comes only from the verified tenant context. */
export function userStateFor(namespace: DurableObjectNamespace<UserState>, ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return namespace.get(namespace.idFromName(tenantObjectName(ctx)));
}
