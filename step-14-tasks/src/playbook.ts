import { z } from "zod";
import { forTenant } from "./db";
import type { TenantContext } from "./tenant";

// Each company's own sales playbook (step 10): a monthly target, product terms and
// sign-off steps, written by a company admin and stored in Neon under row-level
// security (migration 0009). The company-playbook skill (src/skills.ts) is built
// from it for each caller. It is DATA: the skill quotes it, and no tool trusts it
// to decide what is allowed.

/**
 * One line of admin text. Tight on purpose: one line (no line breaks), no
 * backticks (it is quoted inside a fenced block, which a backtick could close),
 * no angle brackets (no HTML or fake tags), at most 200 characters.
 */
const playbookLine = z
  .string()
  .trim()
  .min(3)
  .max(200)
  .regex(/^[^\r\n`<>]+$/, "One line of plain text: no line breaks, backticks or angle brackets.");

export const playbookSchema = z.object({
  monthly_sales_target: z.number().min(0).max(1_000_000_000).describe("The company's monthly revenue target, in its own currency."),
  product_terms: z.array(playbookLine).max(10).describe("Short product terms, one per line, e.g. 'Cooking oil sells only in cartons of 12'. At most 10."),
  sign_off_steps: z.array(playbookLine).max(10).describe("Who must approve what, one per line, e.g. 'Orders over 500,000 need the sales manager'. At most 10."),
});
export type Playbook = z.infer<typeof playbookSchema>;

export const companyPlaybookSchema = playbookSchema.extend({
  saved: z.boolean().describe("false until an admin saves the company's first playbook"),
  version: z.number().int().nullable(),
  changed_at: z.string().nullable(),
});
export type CompanyPlaybook = z.infer<typeof companyPlaybookSchema>;

export const EMPTY_PLAYBOOK: Playbook = { monthly_sales_target: 0, product_terms: [], sign_off_steps: [] };

type Ctx = Pick<TenantContext, "orgId" | "tier" | "database">;

interface Row {
  monthly_sales_target: string;
  product_terms: string[];
  sign_off_steps: string[];
  version: string;
  changed_at: Date;
}

const LATEST = `SELECT monthly_sales_target, product_terms, sign_off_steps, version, changed_at
  FROM company_playbook WHERE org_id = $1 ORDER BY version DESC LIMIT 1`;

/** The company's newest playbook. Not cached: the skill's digest must change the moment an admin saves. */
export async function getCompanyPlaybook(ctx: Ctx): Promise<CompanyPlaybook> {
  return forTenant(ctx, async (db) => {
    const { rows } = await db.query<Row>(LATEST, [ctx.orgId]);
    const row = rows[0];
    if (!row) return { ...EMPTY_PLAYBOOK, saved: false, version: null, changed_at: null };
    return {
      monthly_sales_target: Number(row.monthly_sales_target),
      product_terms: row.product_terms,
      sign_off_steps: row.sign_off_steps,
      saved: true,
      version: Number(row.version),
      changed_at: row.changed_at.toISOString(),
    };
  }, { readOnly: true });
}

/** Saves a new version (only the fields given change). The caller has already checked the admin role. */
export async function updateCompanyPlaybook(ctx: Ctx & Pick<TenantContext, "userId">, changes: Partial<Playbook>): Promise<CompanyPlaybook> {
  await forTenant(ctx, async (db) => {
    // Read and write in one transaction, so the new version starts from the latest one.
    const { rows } = await db.query<Row>(LATEST, [ctx.orgId]);
    const current: Playbook = rows[0]
      ? { monthly_sales_target: Number(rows[0].monthly_sales_target), product_terms: rows[0].product_terms, sign_off_steps: rows[0].sign_off_steps }
      : EMPTY_PLAYBOOK;
    const next = { ...current, ...changes };
    await db.query(
      `INSERT INTO company_playbook (org_id, monthly_sales_target, product_terms, sign_off_steps, changed_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [ctx.orgId, next.monthly_sales_target, next.product_terms, next.sign_off_steps, ctx.userId],
    );
  });
  return getCompanyPlaybook(ctx);
}
