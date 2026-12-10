import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant";

// The tool wrapper in server.ts checks every TOOL's scope, but the extension
// methods (tasks/get, tasks/update, tasks/cancel, skills/list, skills/get and
// resources/read of a skill) are protocol methods: the wrapper never runs for
// them. Each one calls requireScope itself, BEFORE it reads anything. Reading
// company data needs stockroom:read; changing it needs stockroom:write, the same
// split as the read-only and write tools. (The Events methods have their own
// check in event-methods.ts, with the extension's Forbidden code.)

/** Throws a JSON-RPC error naming the missing scope; data.reason is "insufficient_scope". */
export function requireScope(ctx: Pick<TenantContext, "scopes">, scope: string): void {
  if (!ctx.scopes.includes(scope)) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidRequest,
      `Forbidden (403): this connection was not granted the "${scope}" permission. Disconnect and connect the server again, and allow it.`,
      { reason: "insufficient_scope", scope },
    );
  }
}
