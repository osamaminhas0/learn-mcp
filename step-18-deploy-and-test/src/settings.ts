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
  fiscal_year_start: z.number().int().min(1).max(12).describe("The month the fiscal year starts, 1 (January) to 12 (December)."),
  sales_threshold: z.number().min(0).max(1_000_000_000).describe("Order value at or above which an order counts as large and needs review."),
});
export type Settings = z.infer<typeof settingsSchema>;

export const companySettingsSchema = settingsSchema.extend({
  saved: z.boolean().describe("false while the company is still on the defaults"),
  version: z.number().int().nullable(),
  changed_at: z.string().nullable(),
});
export type CompanySettings = z.infer<typeof companySettingsSchema>;

/** What a company starts with until an admin saves its own settings. */
export const DEFAULT_SETTINGS: Settings = { currency: "PKR", fiscal_year_start: 7, sales_threshold: 100_000 };

const CACHE_SECONDS = 300;

type Ctx = Pick<TenantContext, "orgId" | "tier" | "database">;

async function readLatest(ctx: Ctx): Promise<CompanySettings> {
  return forTenant(ctx, async (db) => {
    const { rows } = await db.query<{ currency: string; fiscal_year_start: number; sales_threshold: string; version: string; changed_at: Date }>(
      `SELECT currency, fiscal_year_start, sales_threshold, version, changed_at FROM company_settings
       WHERE org_id = $1 ORDER BY version DESC LIMIT 1`,
      [ctx.orgId],
    );
    const row = rows[0];
    if (!row) return { ...DEFAULT_SETTINGS, saved: false, version: null, changed_at: null };
    return {
      currency: row.currency,
      fiscal_year_start: row.fiscal_year_start,
      sales_threshold: Number(row.sales_threshold),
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
 * the cache. The caller has already checked the admin role.
 */
export async function updateCompanySettings(ctx: Ctx & Pick<TenantContext, "userId">, changes: Partial<Settings>): Promise<CompanySettings> {
  await forTenant(ctx, async (db) => {
    // Read and write in one transaction, so the new version starts from the latest one.
    const { rows } = await db.query<{ currency: string; fiscal_year_start: number; sales_threshold: string }>(
      "SELECT currency, fiscal_year_start, sales_threshold FROM company_settings WHERE org_id = $1 ORDER BY version DESC LIMIT 1",
      [ctx.orgId],
    );
    const current: Settings = rows[0]
      ? { currency: rows[0].currency, fiscal_year_start: rows[0].fiscal_year_start, sales_threshold: Number(rows[0].sales_threshold) }
      : DEFAULT_SETTINGS;
    const next = { ...current, ...changes };
    await db.query(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold, changed_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [ctx.orgId, next.currency, next.fiscal_year_start, next.sales_threshold, ctx.userId],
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
