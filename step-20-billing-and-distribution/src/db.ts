import { env } from "cloudflare:workers";
import { Client } from "pg";
import type { Placement, TenantContext } from "./tenant";
import { traced } from "./trace";

// The tenant router and the ONE way tool code reaches Neon. It picks the
// company's database (shared or dedicated), connects through that database's
// Hyperdrive binding as app_connector (no BYPASSRLS, can't change the schema),
// and always works inside a transaction that has the caller's company set.
// No other file opens a database connection, and no tool knows its tier.

/**
 * A problem the caller can fix, such as an unknown product. Throwing it inside
 * forTenant rolls the transaction back; the tool turns it into a clear message.
 */
export class ToolProblem extends Error {}

/**
 * The allow-list of tenant databases: binding name -> Hyperdrive binding. The
 * tenants table names a binding, and only a name listed here can be used, so a
 * bad row can never make the Worker read some other binding. A new dedicated
 * company gets a new Hyperdrive config, a binding in wrangler.jsonc and a line here.
 */
const DATABASES: Record<string, () => Hyperdrive> = {
  HYPERDRIVE: () => env.HYPERDRIVE,
  HYPERDRIVE_ENTERPRISE: () => env.HYPERDRIVE_ENTERPRISE,
};

export const SHARED: Placement = { tier: "shared", database: "HYPERDRIVE" };

/** The connection string for a placement, or an error if the binding isn't allowed. */
function connectionStringFor(placement: Placement): string {
  const binding = Object.hasOwn(DATABASES, placement.database) ? DATABASES[placement.database] : undefined;
  if (!binding) throw new Error(`Unknown tenant database binding ${JSON.stringify(placement.database)}.`);
  if ((placement.tier === "shared") !== (placement.database === SHARED.database)) {
    throw new Error(`Tier ${placement.tier} can't use binding ${placement.database}.`);
  }
  return binding().connectionString;
}

/**
 * Runs `work` for ONE company, in ONE transaction, in that company's database:
 *   BEGIN; set_config('app.tenant_id', <company>, true); ...work...; COMMIT
 *
 * set_config's third argument `true` makes the setting LOCAL to this transaction.
 * Hyperdrive hands the same pooled connection to other requests afterwards, and a
 * session-wide SET would still be there for them (book lesson 19.9). A local
 * setting ends with COMMIT or ROLLBACK, so it can't leak.
 *
 * Row-level security is forced in dedicated databases too, so the company is set
 * there as well: the tool code and its guarantees are the same on every tier.
 */
export async function forTenant<T>(
  ctx: Pick<TenantContext, "orgId" | "tier" | "database">,
  work: (db: Client) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  if (!ctx.orgId) throw new Error("forTenant needs the caller's company.");
  // Step 17: one span per transaction, with the connection wait as its own child
  // span. A slow call then shows at a glance whether the time went on getting a
  // connection (Hyperdrive, a sleeping Neon branch) or on the queries themselves.
  return traced("neon.transaction", { "db.system": "postgresql", "tenant.tier": ctx.tier, "db.read_only": Boolean(options.readOnly) }, () => runInTransaction(ctx, work, options));
}

async function runInTransaction<T>(
  ctx: Pick<TenantContext, "orgId" | "tier" | "database">,
  work: (db: Client) => Promise<T>,
  options: { readOnly?: boolean },
): Promise<T> {
  // A new client per request is cheap: Hyperdrive keeps the real connections to
  // Neon open and pooled near the database, so connect() doesn't pay for a TLS
  // handshake and a Postgres login every time.
  const client = new Client({ connectionString: connectionStringFor(ctx) });
  // Without a listener, a connection that drops mid-request is an unhandled 'error'
  // event, which crashes the request. With one, the query fails normally.
  // Once we have called end(), the Workers socket may still report "This socket
  // has been closed" after the work is done: that one is expected, not logged.
  let ending = false;
  client.on("error", (error) => {
    if (!ending) console.error(JSON.stringify({ event: "db_connection_error", org: ctx.orgId, error: errorCode(error) }));
  });
  await traced("neon.connect", { "db.system": "postgresql", "tenant.tier": ctx.tier }, () => client.connect());
  try {
    await client.query(options.readOnly ? "BEGIN READ ONLY" : "BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    ending = true;
    await client.end().catch(() => {});
  }
}

/**
 * Where a company's data lives, read from the SHARED database's tenants table,
 * as that company (row-level security lets it see only its own row). No row
 * means the shared tier. Called by the tenant module, which caches the answer.
 */
export async function placementFromDatabase(orgId: string): Promise<Placement> {
  const rows = await forTenant({ orgId, ...SHARED }, async (db) => {
    const result = await db.query<{ tier: Placement["tier"]; database_binding: string }>(
      "SELECT tier, database_binding FROM tenants WHERE org_id = $1",
      [orgId],
    );
    return result.rows;
  }, { readOnly: true });
  const row = rows[0];
  return row ? { tier: row.tier, database: row.database_binding } : SHARED;
}

/** A Stripe object ID we look companies up by: a Checkout session or a subscription. */
const STRIPE_REF = /^(cs_(test|live)_[A-Za-z0-9]{10,200}|sub_[A-Za-z0-9]{6,200})$/;

/**
 * Step 20: the ONE way a Stripe webhook finds its company. The webhook has no
 * signed-in user, so no company is set and forced row-level security hides every
 * billing row. This sets app.stripe_ref (never app.tenant_id) for one READ-ONLY
 * transaction in the shared database; migration 0015's stripe_lookup policies
 * then show only the row with that exact Stripe ID, which we recorded when OUR
 * server created the Checkout session (or when that session's payment completed).
 * It returns only that row's company. The caller then changes the plan inside
 * forTenant, as that company. The ID comes from a signature-verified event; an
 * ID we never recorded matches nothing and returns null.
 */
export async function companyForStripeRef(ref: string): Promise<string | null> {
  if (!STRIPE_REF.test(ref)) return null;
  const sql = ref.startsWith("cs_")
    ? "SELECT org_id FROM billing_checkouts WHERE session_id = $1"
    : "SELECT DISTINCT org_id FROM billing_plan_changes WHERE stripe_subscription = $1";
  return traced("neon.stripe_lookup", { "db.system": "postgresql" }, async () => {
    const client = new Client({ connectionString: connectionStringFor(SHARED) });
    let ending = false;
    client.on("error", (error) => {
      if (!ending) console.error(JSON.stringify({ event: "db_connection_error", org: null, error: errorCode(error) }));
    });
    await client.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SELECT set_config('app.stripe_ref', $1, true)", [ref]);
      const { rows } = await client.query<{ org_id: string }>(sql, [ref]);
      await client.query("COMMIT");
      // One company or none: two companies for one ID would be a bug, so refuse it.
      return rows.length === 1 ? rows[0].org_id : null;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      ending = true;
      await client.end().catch(() => {});
    }
  });
}

/**
 * What we may log about a database error: its SQLSTATE code and constraint name.
 * Never the message's detail, which can quote row values such as an email
 * (`Key (org_id, email)=(...) already exists`), and logs are not tenant-scoped.
 */
export function errorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const { code, constraint } = error as { code?: string; constraint?: string };
    if (code) return constraint ? `${code} (${constraint})` : code;
  }
  return error instanceof Error ? error.name : "unknown error";
}
