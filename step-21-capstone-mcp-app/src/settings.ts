import { env } from "cloudflare:workers";
import { z } from "zod";
import { cacheDelete, cachePut } from "./cache";
import { forTenant } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

// Each company's own settings (book lesson 19.11): stored in Neon under
// row-level security, in that company's own database, and cached in Workers KV
// under "org:<orgId>:settings". The cache is deleted after every update.

export const settingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/).describe("ISO 4217 currency code, e.g. PKR, USD, AED."),
  reminder_after_days: z
    .number()
    .int()
    .min(1)
    .max(60)
    .describe("How many days late a delivery may be before the manager is reminded, and the days between reminders after that."),
});
export type Settings = z.infer<typeof settingsSchema>;

export const companySettingsSchema = settingsSchema.extend({
  saved: z.boolean().describe("false while the company is still on the defaults"),
  version: z.number().int().nullable(),
  changed_at: z.string().nullable(),
});
export type CompanySettings = z.infer<typeof companySettingsSchema>;

/** What a company starts with until an admin saves its own settings. */
export const DEFAULT_SETTINGS: Settings = { currency: "PKR", reminder_after_days: 3 };

const CACHE_SECONDS = 300;

type Ctx = Pick<TenantContext, "orgId">;

async function readLatest(ctx: Ctx): Promise<CompanySettings> {
  return forTenant(ctx, async (db) => {
    const { rows } = await db.query<{ currency: string; reminder_after_days: number; version: string; changed_at: Date }>(
      `SELECT currency, reminder_after_days, version, changed_at FROM company_settings
       WHERE org_id = $1 ORDER BY version DESC LIMIT 1`,
      [ctx.orgId],
    );
    const row = rows[0];
    if (!row) return { ...DEFAULT_SETTINGS, saved: false, version: null, changed_at: null };
    return {
      currency: row.currency,
      reminder_after_days: row.reminder_after_days,
      saved: true,
      version: Number(row.version),
      changed_at: row.changed_at.toISOString(),
    };
  }, { readOnly: true });
}

/** Reads the company's settings, from KV when cached. */
export async function getCompanySettings(ctx: Ctx): Promise<CompanySettings> {
  const key = tenantKey(ctx, "settings");
  const cached = await env.TENANT_KV.get(key, "json");
  const parsed = companySettingsSchema.safeParse(cached);
  if (parsed.success) return parsed.data;
  const fresh = await readLatest(ctx);
  await cachePut("settings", key, fresh, CACHE_SECONDS); // best effort: see src/cache.ts
  return fresh;
}

/**
 * Saves a new version of the settings (only the fields given change) and clears
 * the cache. The caller has already checked the manager role.
 */
export async function updateCompanySettings(ctx: Ctx & Pick<TenantContext, "userId">, changes: Partial<Settings>): Promise<CompanySettings> {
  await forTenant(ctx, async (db) => {
    // Read and write in one transaction, so the new version starts from the latest one.
    const { rows } = await db.query<{ currency: string; reminder_after_days: number }>(
      "SELECT currency, reminder_after_days FROM company_settings WHERE org_id = $1 ORDER BY version DESC LIMIT 1",
      [ctx.orgId],
    );
    const current: Settings = rows[0]
      ? { currency: rows[0].currency, reminder_after_days: rows[0].reminder_after_days }
      : DEFAULT_SETTINGS;
    const next = { ...current, ...changes };
    await db.query(
      `INSERT INTO company_settings (org_id, currency, reminder_after_days, changed_by)
       VALUES ($1, $2, $3, $4)`,
      [ctx.orgId, next.currency, next.reminder_after_days, ctx.userId],
    );
  });
  // Delete AFTER the commit: a reader can't re-cache the old values once the new
  // row is visible. (A read that started before the commit may re-cache the old
  // values for at most CACHE_SECONDS; settings are not security decisions.)
  // If the delete fails (src/cache.ts), the old values stay cached until their
  // expiry; the caller still gets the saved values, read from the database.
  await cacheDelete("settings", tenantKey(ctx, "settings"));
  const fresh = await readLatest(ctx);
  await cachePut("settings", tenantKey(ctx, "settings"), fresh, CACHE_SECONDS);
  return fresh;
}
