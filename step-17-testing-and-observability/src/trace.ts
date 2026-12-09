import * as workers from "cloudflare:workers";

// Custom spans (step 17). Cloudflare already traces every request and every
// binding call (D1, KV, queues, Workflows, fetch) on its own. These named spans
// add what it can't know: which TOOL a call was, how long its Neon transaction
// took (including the wait for a Hyperdrive connection), and which queue send or
// Workflow call belongs to which tool. In the dashboard one tool call then reads
// as a tree: mcp.tool list_orders > neon.transaction > (the pg socket I/O).
//
// Span attributes follow the same rule as the logs (src/log.ts): IDs, names,
// counts and outcomes only. Never a token, a tool's arguments, or row data.

export type SpanAttributes = Record<string, string | number | boolean>;

interface Span {
  setAttribute(key: string, value: string | number | boolean): unknown;
  setStatus(status: { code: "unset" | "ok" | "error"; message?: string }): unknown;
  recordException(error: unknown): unknown;
}

interface Tracing {
  enterSpan<T>(name: string, callback: (span: Span) => T): T;
}

/**
 * The Workers tracing API, or undefined where the runtime has none (an older
 * workerd, such as the one the tests may run in). Read once per call, not at
 * module load, so tests can swap it.
 */
function tracingApi(): Tracing | undefined {
  const api = (workers as unknown as { tracing?: Tracing }).tracing;
  return typeof api?.enterSpan === "function" ? api : undefined;
}

/**
 * Runs `work` inside a span named `name`. The span ends when the work settles;
 * a thrown error marks the span as an error (its class name only, never the
 * message, which can quote row values) and is re-thrown unchanged. Without a
 * tracing API it just runs the work, so tracing can never break a tool.
 */
export async function traced<T>(name: string, attributes: SpanAttributes, work: (span?: Span) => Promise<T>): Promise<T> {
  const api = tracingApi();
  if (!api) return work();
  return api.enterSpan(name, async (span) => {
    for (const [key, value] of Object.entries(attributes)) span.setAttribute(key, value);
    try {
      const result = await work(span);
      span.setStatus({ code: "ok" });
      return result;
    } catch (error) {
      span.setStatus({ code: "error", message: errorName(error) });
      throw error;
    }
  });
}

/** The class of an error, safe to log and to put in a span: never its message. */
export function errorName(error: unknown): string {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return `sqlstate_${code}`;
  }
  return error instanceof Error ? error.name : typeof error;
}
