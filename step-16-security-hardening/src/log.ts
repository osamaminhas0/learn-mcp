import type { TenantContext } from "./tenant";

// One structured log line per tool call (book lesson 18.12, rule 6): company,
// user, request, tool, outcome and duration. Never the token, the tool's
// arguments or its results, which can hold customer data. Workers Logs keeps
// these lines, and the "org" field lets you filter one company's calls.

export type Outcome = "ok" | "error" | "forbidden" | "rate_limited" | "threw" | "confirmation_asked";

export function logToolCall(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId" | "tier">, tool: string, outcome: Outcome, ms: number): void {
  console.log(JSON.stringify({ event: "tool_call", org: ctx.orgId, user: ctx.userId, requestId: ctx.requestId, tier: ctx.tier, tool, outcome, ms }));
}
