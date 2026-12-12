// The Claude Code path of the eval: `npm run evals -- --runner=claude-code`.
//
// The same cases and the same grading as the API path, but no API key: each request
// goes to `claude -p` (Claude Code, signed in to your Claude plan) with this step's
// server attached as its only MCP server and Claude Code's own tools (files, shell,
// web) switched off. The model chooses from the server's real tools/list, as a chat
// client's model does.
//
// Choice: no tool is approved, so Claude Code refuses to run any call. The first call
// the model tried is what gets graded; nothing runs and nothing changes.
// Live (--live): only the read-only tools are approved (--allowedTools), so the "live"
// cases really run on the server, and a call that returns an error fails the case.
//
// One-time setup: `claude auth login` in a terminal. A run uses plan usage, not money.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ClaudeCodeCall {
  name: string;
  input: Record<string, unknown> | null;
  /** null while no result came back (a refused call in a choice run never runs). */
  isError: boolean | null;
}
export interface ClaudeCodeOutcome {
  calls: ClaudeCodeCall[];
  error?: string;
}
export interface ClaudeCodeOptions {
  server: string;
  token: string;
  model: string;
  effort: string;
  system: string;
  /** Tool names Claude Code may really run; empty for a choice run. */
  allow: string[];
  /** An earlier message in the same chat. It is answered first; only calls after it are returned. */
  before?: string;
}

const PREFIX = "mcp__stockroom__";
const TIMEOUT_MS = 240_000;

export async function askClaudeCode(prompt: string, o: ClaudeCodeOptions): Promise<ClaudeCodeOutcome> {
  // The token goes in a private temp file that Claude Code reads, deleted right after.
  // Running in that empty folder also means no project CLAUDE.md is picked up.
  const dir = mkdtempSync(join(tmpdir(), "stockroom-eval-"));
  const config = join(dir, "mcp.json");
  writeFileSync(config, JSON.stringify({ mcpServers: { stockroom: { type: "http", url: `${o.server}/mcp`, headers: { Authorization: `Bearer ${o.token}` } } } }), { mode: 0o600 });
  const args = [
    "-p", ...(o.before ? ["--input-format", "stream-json"] : [prompt]),
    "--output-format", "stream-json", "--verbose",
    "--mcp-config", config, "--strict-mcp-config", // only this server, none of your own
    "--tools", "", //                                   no files, shell or web: only Stockroom's tools
    "--setting-sources", "", //                         ignore your Claude Code settings and hooks
    "--disable-slash-commands", //                      and your skills
    "--system-prompt", o.system, //                     a chat assistant's prompt, not a coding agent's
    "--model", o.model,
    "--effort", o.effort,
    "--no-session-persistence",
    "--max-turns", o.allow.length ? "4" : "1",
    ...(o.allow.length ? ["--allowedTools", o.allow.map((n) => PREFIX + n).join(",")] : []),
  ];
  try {
    const run = await new Promise<{ stdout: string; stderr: string; timedOut: boolean }>((resolve, reject) => {
      const child = spawn("claude", args, { cwd: dir, shell: false, windowsHide: true });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      // With an earlier message: send it, wait for its answer (a "result" line), then send
      // the case's own prompt in the same chat and keep only what comes after it.
      const say = (text: string) => child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
      let answered = !o.before;
      child.stdout.on("data", (d: Buffer) => {
        stdout += d.toString("utf8");
        if (!o.before) return;
        const end = endOfAnswer(stdout);
        if (end < 0) return;
        if (!answered) {
          answered = true;
          stdout = stdout.slice(end);
          say(prompt);
        } else child.stdin.end();
      });
      if (o.before) say(o.before);
      else child.stdin.end();
      child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, TIMEOUT_MS);
      child.on("error", reject);
      child.on("close", () => {
        clearTimeout(timer);
        resolve({ stdout, stderr, timedOut });
      });
    });
    if (run.timedOut) return { calls: [], error: `timed out after ${TIMEOUT_MS / 1000} s` };
    return parse(run.stdout, run.stderr);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { calls: [], error: code === "ENOENT" ? "the claude command was not found (install Claude Code)" : (error as Error).message };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Where the first finished answer (a line of type "result") ends in the output, or -1. */
function endOfAnswer(stdout: string): number {
  let start = 0;
  for (let nl = stdout.indexOf("\n"); nl >= 0; nl = stdout.indexOf("\n", start)) {
    const line = stdout.slice(start, nl);
    start = nl + 1;
    try {
      if ((JSON.parse(line) as { type?: string }).type === "result") return start;
    } catch {
      // not a JSON line: skip it
    }
  }
  return -1;
}

/** Reads Claude Code's stream-json lines: the Stockroom tool calls, their results, and the final status. */
function parse(stdout: string, stderr: string): ClaudeCodeOutcome {
  const calls = new Map<string, ClaudeCodeCall>();
  let error: string | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    let event: { type?: string; subtype?: string; is_error?: boolean; result?: string; message?: { content?: unknown } };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const blocks = Array.isArray(event.message?.content) ? (event.message.content as Record<string, unknown>[]) : [];
    if (event.type === "assistant") {
      for (const b of blocks) {
        if (b.type === "tool_use" && typeof b.name === "string" && b.name.startsWith(PREFIX)) {
          calls.set(String(b.id), { name: b.name.slice(PREFIX.length), input: (b.input as Record<string, unknown>) ?? null, isError: null });
        }
      }
    }
    if (event.type === "user") {
      for (const b of blocks) {
        const call = b.type === "tool_result" ? calls.get(String(b.tool_use_id)) : undefined;
        if (call) call.isError = b.is_error === true;
      }
    }
    // Stopping at --max-turns is expected in a choice run; anything else that failed is an error.
    if (event.type === "result" && event.is_error && event.subtype !== "error_max_turns") {
      error = String(event.result ?? event.subtype ?? "Claude Code failed").slice(0, 160);
    }
  }
  if (!calls.size && !error && stderr.trim()) error = stderr.trim().split("\n")[0].slice(0, 160);
  return { calls: [...calls.values()], ...(error ? { error } : {}) };
}
