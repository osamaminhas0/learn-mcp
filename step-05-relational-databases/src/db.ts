import { Client } from "pg";

// One short-lived connection per tool call. Workers can't keep a connection open
// between requests, so we connect, run the fixed queries, and close. Step 6 puts
// Hyperdrive in front of Neon, which pools these connections for us.

/** Runs `work` with a fresh connection to Neon, and always closes it afterwards. */
export async function withDatabase<T>(connectionString: string, work: (client: Client) => Promise<T>): Promise<T> {
  if (!connectionString) throw new Error("DATABASE_URL is not set. Add it to .dev.vars, or run `npx wrangler secret put DATABASE_URL`.");
  const client = new Client({ connectionString });
  // Without a listener, a connection that drops mid-request is an unhandled 'error'
  // event, which crashes the request. With one, it is logged and the query fails normally.
  client.on("error", (error) => console.error("Neon connection error:", error.message));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}
