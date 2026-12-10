import { env } from "cloudflare:workers";
import { Client } from "pg";
import type { TenantContext } from "./tenant";
import { traced } from "./trace";

// The ONE way tool code reaches Neon. It connects through the HYPERDRIVE binding
// as app_connector (no BYPASSRLS, can't change the schema), and always works
// inside a transaction that has the caller's company set. No other file opens a
// database connection. Every company is on the shared tier: the enterprise tier
// (a dedicated database per company) is an extra Stockroom Inventory left out.

/**
 * A problem the caller can fix, such as an unknown product. Throwing it inside
 * forTenant rolls the transaction back; the tool turns it into a clear message.
 */
export class ToolProblem extends Error {}

/**
 * Runs `work` for ONE company, in ONE transaction, in that company's database:
 *   BEGIN; set_config('app.tenant_id', <company>, true); ...work...; COMMIT
 *
 * set_config's third argument `true` makes the setting LOCAL to this transaction.
 * Hyperdrive hands the same pooled connection to other requests afterwards, and a
 * session-wide SET would still be there for them (book lesson 19.9). A local
 * setting ends with COMMIT or ROLLBACK, so it can't leak.
 *
 */
export async function forTenant<T>(
  ctx: Pick<TenantContext, "orgId">,
  work: (db: Client) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  if (!ctx.orgId) throw new Error("forTenant needs the caller's company.");
  // Step 17: one span per transaction, with the connection wait as its own child
  // span. A slow call then shows at a glance whether the time went on getting a
  // connection (Hyperdrive, a sleeping Neon branch) or on the queries themselves.
  return traced("neon.transaction", { "db.system": "postgresql", "db.read_only": Boolean(options.readOnly) }, () => runInTransaction(ctx, work, options));
}

async function runInTransaction<T>(
  ctx: Pick<TenantContext, "orgId">,
  work: (db: Client) => Promise<T>,
  options: { readOnly?: boolean },
): Promise<T> {
  // A new client per request is cheap: Hyperdrive keeps the real connections to
  // Neon open and pooled near the database, so connect() doesn't pay for a TLS
  // handshake and a Postgres login every time.
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  // Without a listener, a connection that drops mid-request is an unhandled 'error'
  // event, which crashes the request. With one, the query fails normally.
  // Once we have called end(), the Workers socket may still report "This socket
  // has been closed" after the work is done: that one is expected, not logged.
  let ending = false;
  client.on("error", (error) => {
    if (!ending) console.error(JSON.stringify({ event: "db_connection_error", org: ctx.orgId, error: errorCode(error) }));
  });
  await traced("neon.connect", { "db.system": "postgresql" }, () => client.connect());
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
