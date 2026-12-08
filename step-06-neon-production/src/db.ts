import { env } from "cloudflare:workers";
import { Client } from "pg";

// The ONE way tool code reaches Neon. It goes through Hyperdrive, as the
// app_connector role (no BYPASSRLS, can't change the schema), and always inside a
// transaction that has the caller's company set. No other file opens a connection.

/**
 * A problem the caller can fix, such as an unknown product. Throwing it inside
 * forTenant rolls the transaction back; the tool turns it into a clear message.
 */
export class ToolProblem extends Error {}

/**
 * Runs `work` for ONE company, in ONE transaction:
 *   BEGIN; set_config('app.tenant_id', <company>, true); ...work...; COMMIT
 *
 * set_config's third argument `true` makes the setting LOCAL to this transaction.
 * Hyperdrive hands the same pooled connection to other requests afterwards, and a
 * session-wide SET would still be there for them (book lesson 19.9). A local
 * setting ends with COMMIT or ROLLBACK, so it can't leak.
 *
 * The company is a query parameter ($1), never pasted into SQL, and it comes only
 * from the verified token (tenant.ts), never from tool input.
 */
export async function forTenant<T>(
  orgId: string,
  work: (db: Client) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  if (!orgId) throw new Error("forTenant needs the caller's company.");
  // A new client per request is cheap: Hyperdrive keeps the real connections to
  // Neon open and pooled near the database, so connect() doesn't pay for a TLS
  // handshake and a Postgres login every time.
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  // Without a listener, a connection that drops mid-request is an unhandled 'error'
  // event, which crashes the request. With one, the query fails normally.
  client.on("error", (error) => console.error("database connection error:", errorCode(error)));
  await client.connect();
  try {
    await client.query(options.readOnly ? "BEGIN READ ONLY" : "BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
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
