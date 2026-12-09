import { RELEASE, workerVersion } from "./release";
import type { TenantContext } from "./tenant";

// One structured log line per tool call (book lessons 17.10 and 18.16): which
// company, which user, which request, which tool, how it ended, why it failed and
// how long it took. Workers Logs stores each line as JSON, so you can filter by
// any field: every call of one tool, every error of one company, one request.
//
// What is NEVER logged: the token, the tool's arguments and its results (they can
// hold customer names, emails and amounts), and an error's message (a database
// error can quote a row value). User and company are opaque IDs, not emails.
// test/observability.test.ts checks this on real calls.

export type Outcome = "ok" | "error" | "forbidden" | "rate_limited" | "threw" | "confirmation_asked" | "over_limit";

export interface ToolCallLog {
  event: "tool_call";
  org: string;
  user: string;
  requestId: string;
  tier: TenantContext["tier"];
  tool: string;
  /** read (readOnlyHint) or write: reads and writes have separate rate limits. */
  kind: "read" | "write";
  outcome: Outcome;
  /** Why it did not end "ok": a class of failure, never a message. Null when ok. */
  errorType: string | null;
  ms: number;
  /** Step 18: the release (semantic version) and Worker version that served the call. */
  release: string;
  version: string;
}

export function toolCallLog(
  ctx: Pick<TenantContext, "orgId" | "userId" | "requestId" | "tier">,
  tool: string,
  kind: "read" | "write",
  outcome: Outcome,
  ms: number,
  errorType: string | null = null,
): ToolCallLog {
  return {
    event: "tool_call",
    org: ctx.orgId,
    user: ctx.userId,
    requestId: ctx.requestId,
    tier: ctx.tier,
    tool,
    kind,
    outcome,
    errorType: outcome === "ok" ? null : (errorType ?? outcome),
    ms,
    release: RELEASE,
    version: workerVersion(),
  };
}

export function logToolCall(...args: Parameters<typeof toolCallLog>): void {
  console.log(JSON.stringify(toolCallLog(...args)));
}
