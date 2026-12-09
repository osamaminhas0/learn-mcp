// npm run evals [-- --live] [--staging] [--only M01,S03] [--skip-choice] [--gate] [--set dashboard]
//
// The step 17 tool-selection eval: does the MODEL pick the right tool, with the
// right arguments, for 30 realistic requests (evals/tool-cases.json)? Tests can't
// answer that: a reworded description passes every test and still breaks a
// customer's workflow. This script measures it against a real model.
//
// Part 1, choice only (default): reads the tool definitions from the deployed
// server's tools/list, sends each request to the Claude API with those
// definitions, and records which tool and arguments the model chooses. Nothing
// runs: the tool calls are only read, never executed. Cheap and safe.
//
// Part 2, live (--live): the requests marked "live" (all read-only) are sent with
// the deployed server attached through the Claude API's MCP connector, which REALLY
// calls the tools, signed in as the eval user. Only read-only tools are enabled
// (an allowlist), so the run can't change data. The connector returns no widgets,
// so widgets are checked in the manual pass in Claude and ChatGPT.
//
// Needs, in the git-ignored .env:
//   ANTHROPIC_API_KEY   your Claude API key (each run costs a few cents; the cost is printed)
//   EVAL_PASSWORD       written by this script on its first run (a test-only account)
// Optional: EVAL_SERVER_URL (default: this step's deployed Worker), EVAL_EMAIL,
// EVAL_MODEL (default claude-opus-5-5), EVAL_EFFORT (default low).
//
// Step 19: --set dashboard runs the 20 dashboard requests in evals/dashboard-cases.json
// instead (intent to the right panels, and to the right widget). An `includes` entry
// checks that an array argument (the dashboard's panels) contains those values, in any
// order, because the model may add a sensible extra panel.
//
// Writes evals/results/automated-<date>[-<set>].json and .md, and prints the table.
import Anthropic from "@anthropic-ai/sdk";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readEnvFile, writeEnvFile } from "./migrations.ts";
import { RemoteClient } from "./remote-client.ts";

interface EvalCase {
  id: string;
  persona: "manager" | "staff";
  prompt: string;
  tool: string;
  args: Record<string, unknown>;
  includes?: Record<string, unknown[]>;
  widget?: string;
  acceptable?: string[];
  live?: boolean;
}
interface ListedTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
  _meta?: { ui?: { resourceUri?: string } };
}
type Verdict = "pass" | "alt" | "wrong_args" | "wrong_tool" | "no_tool" | "error";
interface Row {
  id: string;
  part: "choice" | "live";
  expected: string;
  chosen: string;
  args: Record<string, unknown> | null;
  verdict: Verdict;
  note: string;
}

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url).href);
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(name);
const option = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const setting = (key: string, fallback?: string) => process.env[key] ?? readEnvFile(key) ?? fallback;

// Step 18: --staging aims at the staging Worker, as the release pipeline does before production.
const DEFAULT_SERVER = flag("--staging") ? "https://learn-mcp-step-19-staging.osama-minhas-2.workers.dev" : "https://learn-mcp-step-19.osama-minhas-2.workers.dev";
const SERVER = (setting("EVAL_SERVER_URL", DEFAULT_SERVER) as string).replace(/\/$/, "");
const EMAIL = setting("EVAL_EMAIL", "eval-bot@stockroom-evals.example") as string;
const MODEL = setting("EVAL_MODEL", "claude-opus-5-5") as string;
const EFFORT = setting("EVAL_EFFORT", "low") as "low" | "medium" | "high";
// Claude Opus 5.5 list prices per million tokens (cache reads 0.05x of input, writes 1.25x).
const PRICE = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 };

const apiKey = setting("ANTHROPIC_API_KEY");
if (!apiKey) {
  console.error("Set ANTHROPIC_API_KEY in this step's .env (never in chat or in a committed file), then run again.");
  process.exit(1);
}
const client = new Anthropic({ apiKey });

const SET = option("--set") === "dashboard" ? "dashboard" : "tools";
const SUFFIX = SET === "dashboard" ? "-dashboard" : "";
const { cases: allCases } = JSON.parse(readFileSync(here(SET === "dashboard" ? "../evals/dashboard-cases.json" : "../evals/tool-cases.json"), "utf8")) as { cases: EvalCase[] };
const only = option("--only")?.split(",");
const cases = only ? allCases.filter((c) => only.includes(c.id)) : allCases;

// ---------------------------------------------------------------------------
// Sign in as the eval user, the way Claude or ChatGPT do (OAuth with PKCE),
// through the shared client in scripts/remote-client.ts.
// ---------------------------------------------------------------------------
const remote = new RemoteClient(SERVER);

async function signIn(): Promise<string> {
  let password = setting("EVAL_PASSWORD");
  const firstRun = !password;
  if (!password) {
    password = randomBytes(24).toString("base64url");
    writeEnvFile("EVAL_PASSWORD", password);
  }
  const token = await remote.signIn({ email: EMAIL, password, name: "Eval Bot", signUp: firstRun }, "Stockroom eval script");
  if (firstRun) console.log(`Signed up the eval user ${EMAIL}. Seed its company once: npm run db:seed -- ${EMAIL} --production`);
  return token;
}

/** tools/list from the deployed server, in the 2026-07-28 format the tests use. */
async function listTools(token: string): Promise<ListedTool[]> {
  const { status, body } = await remote.mcp(token, "tools/list");
  if (status !== 200 || !body?.result) throw new Error(`tools/list failed (HTTP ${status}).`);
  return (body.result as unknown as { tools: ListedTool[] }).tools;
}

// ---------------------------------------------------------------------------
// Grading
// ---------------------------------------------------------------------------
function grade(c: EvalCase, chosen: string | null, args: Record<string, unknown> | null): { verdict: Verdict; note: string } {
  if (!chosen) return { verdict: "no_tool", note: "answered without calling a tool" };
  const alt = (c.acceptable ?? []).includes(chosen);
  if (chosen !== c.tool && !alt) return { verdict: "wrong_tool", note: `expected ${c.tool}` };
  if (alt) return { verdict: "alt", note: `acceptable alternative to ${c.tool}` };
  const wrong = Object.entries(c.args).filter(([k, v]) => JSON.stringify(args?.[k]) !== JSON.stringify(v));
  for (const [k, want] of Object.entries(c.includes ?? {})) {
    const got = Array.isArray(args?.[k]) ? (args[k] as unknown[]) : [];
    const missing = want.filter((v) => !got.includes(v));
    if (missing.length) wrong.push([k, `${JSON.stringify(want)} (missing ${missing.join(", ")})`]);
  }
  if (wrong.length) return { verdict: "wrong_args", note: wrong.map(([k, v]) => `${k}: expected ${JSON.stringify(v)}, got ${JSON.stringify(args?.[k])}`).join("; ") };
  return { verdict: "pass", note: c.widget ? `widget ${c.widget.split("/").pop()} (checked in the manual pass)` : "" };
}

const usage = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
function count(u: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }) {
  usage.input += u.input_tokens;
  usage.output += u.output_tokens;
  usage.cacheWrite += u.cache_creation_input_tokens ?? 0;
  usage.cacheRead += u.cache_read_input_tokens ?? 0;
}
const dollars = () => (usage.input * PRICE.input + usage.output * PRICE.output + usage.cacheWrite * PRICE.cacheWrite + usage.cacheRead * PRICE.cacheRead) / 1e6;

const today = new Date().toISOString().slice(0, 10);
// The same system prompt for every case (no per-case text), so the tool list and
// this prompt are cached once and read at a tenth of the price afterwards.
const SYSTEM = `You are an AI assistant connected to Stockroom, the back-office system of the user's company (a grocery distributor in Pakistan). Use the Stockroom tools to answer from the company's real data or to do what the user asks. Today is ${today}.`;
const personaLine = (c: EvalCase) => (c.persona === "manager" ? "(I'm the sales manager and an admin of our company.)" : "(I work on the sales team.)");

// ---------------------------------------------------------------------------
// Part 1: which tool does the model choose? (nothing is executed)
// ---------------------------------------------------------------------------
async function choiceRun(tools: ListedTool[]): Promise<Row[]> {
  const definitions: Anthropic.Tool[] = tools.map((t, i) => {
    const { $schema: _ignored, ...schema } = t.inputSchema as Record<string, unknown>;
    return {
      name: t.name,
      description: t.description ?? "",
      input_schema: schema as Anthropic.Tool.InputSchema,
      // One cache breakpoint after the last tool: the whole tool list is cached.
      ...(i === tools.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
    };
  });
  const rows: Row[] = [];
  for (const c of cases) {
    try {
      const response = await client.messages.create({
        model: MODEL,
        max_tokens: 4000,
        output_config: { effort: EFFORT },
        system: SYSTEM,
        tools: definitions,
        tool_choice: { type: "auto" },
        messages: [{ role: "user", content: `${personaLine(c)} ${c.prompt}` }],
      });
      count(response.usage);
      // The tool call is a structured tool_use block: read its name and input, never the text.
      const call = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      const { verdict, note } = response.stop_reason === "refusal" ? { verdict: "error" as const, note: "refused" } : grade(c, call?.name ?? null, (call?.input as Record<string, unknown>) ?? null);
      rows.push({ id: c.id, part: "choice", expected: c.tool, chosen: call?.name ?? "-", args: (call?.input as Record<string, unknown>) ?? null, verdict, note });
    } catch (error) {
      rows.push({ id: c.id, part: "choice", expected: c.tool, chosen: "-", args: null, verdict: "error", note: error instanceof Anthropic.APIError ? `API ${error.status}` : (error as Error).name });
    }
    process.stdout.write(`${rows.at(-1)!.verdict === "pass" || rows.at(-1)!.verdict === "alt" ? "." : "x"}`);
  }
  process.stdout.write("\n");
  return rows;
}

// ---------------------------------------------------------------------------
// Part 2: the real server, through the MCP connector (read-only tools only)
// ---------------------------------------------------------------------------
async function liveRun(tools: ListedTool[], token: string): Promise<Row[]> {
  const readOnly = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
  const rows: Row[] = [];
  for (const c of cases.filter((x) => x.live)) {
    try {
      const response = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 8000,
        output_config: { effort: EFFORT },
        system: SYSTEM,
        betas: ["mcp-client-2025-11-20"],
        mcp_servers: [{ type: "url", url: `${SERVER}/mcp`, name: "stockroom", authorization_token: token }],
        // Allowlist: every tool off by default, then only the read-only ones on.
        tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false }, configs: Object.fromEntries(readOnly.map((n) => [n, { enabled: true }])) }],
        messages: [{ role: "user", content: `${personaLine(c)} ${c.prompt}` }],
      });
      count(response.usage);
      const call = response.content.find((b): b is Anthropic.Beta.BetaMCPToolUseBlock => b.type === "mcp_tool_use");
      const result = call && response.content.find((b): b is Anthropic.Beta.BetaMCPToolResultBlock => b.type === "mcp_tool_result" && b.tool_use_id === call.id);
      let { verdict, note } = grade(c, call?.name ?? null, (call?.input as Record<string, unknown>) ?? null);
      if ((verdict === "pass" || verdict === "alt") && result?.is_error) {
        verdict = "error";
        note = "the tool ran but returned an error";
      } else if (verdict === "pass" || verdict === "alt") {
        note = "ran on the real server and returned data";
      }
      rows.push({ id: c.id, part: "live", expected: c.tool, chosen: call?.name ?? "-", args: (call?.input as Record<string, unknown>) ?? null, verdict, note });
    } catch (error) {
      rows.push({ id: c.id, part: "live", expected: c.tool, chosen: "-", args: null, verdict: "error", note: error instanceof Anthropic.APIError ? `API ${error.status}: ${error.message.slice(0, 120)}` : (error as Error).name });
    }
    process.stdout.write(`${rows.at(-1)!.verdict === "pass" || rows.at(-1)!.verdict === "alt" ? "." : "x"}`);
  }
  process.stdout.write("\n");
  return rows;
}

// ---------------------------------------------------------------------------
const token = await signIn();
const tools = await listTools(token);
console.log(`${tools.length} tools on ${SERVER}; model ${MODEL}, effort ${EFFORT}; ${cases.length} cases.`);
const rows = [...(flag("--skip-choice") ? [] : await choiceRun(tools)), ...(flag("--live") ? await liveRun(tools, token) : [])];

const summary = (part: Row["part"]) => {
  const mine = rows.filter((r) => r.part === part);
  const ok = mine.filter((r) => r.verdict === "pass" || r.verdict === "alt").length;
  return mine.length ? `${part}: ${ok}/${mine.length} passed (${Math.round((100 * ok) / mine.length)}%)` : "";
};
const table = [
  "| Case | Part | Expected tool | Chosen tool | Result | Note |",
  "| --- | --- | --- | --- | --- | --- |",
  ...rows.map((r) => `| ${r.id} | ${r.part} | \`${r.expected}\` | \`${r.chosen}\` | ${r.verdict} | ${r.note.replace(/\|/g, "/")} |`),
].join("\n");
const header = `# Automated eval run, ${today}\n\nServer \`${SERVER}\`, model \`${MODEL}\` (effort ${EFFORT}), ${tools.length} tools. ${[summary("choice"), summary("live")].filter(Boolean).join("; ")}. Tokens: ${usage.input} input, ${usage.cacheWrite} cache-write, ${usage.cacheRead} cache-read, ${usage.output} output; about $${dollars().toFixed(2)}.\n\n"alt" means the model chose a tool listed as an acceptable alternative.\n\n`;
mkdirSync(here("../evals/results"), { recursive: true });
writeFileSync(here(`../evals/results/automated-${today}${SUFFIX}.md`), header + table + "\n");
writeFileSync(here(`../evals/results/automated-${today}${SUFFIX}.json`), JSON.stringify({ set: SET, date: today, server: SERVER, model: MODEL, effort: EFFORT, usage, dollars: Number(dollars().toFixed(4)), rows }, null, 2) + "\n");
console.log("\n" + table + "\n");
console.log([summary("choice"), summary("live")].filter(Boolean).join("\n"));
console.log(`About $${dollars().toFixed(2)} for this run. Written to evals/results/automated-${today}${SUFFIX}.md and .json.`);
// A release gate (step 18) reads the exit code: fail if fewer than 90% of the choices pass,
// and with --gate also if the pass rate dropped below the last accepted release's
// (evals/release-baseline.json, which `npm run release:gate -- --accept` raises).
const choice = rows.filter((r) => r.part === "choice");
if (flag("--gate") && choice.length && SET === "tools") {
  const baseline = JSON.parse(readFileSync(here("../evals/release-baseline.json"), "utf8")) as { passRate: number };
  const rate = choice.filter((r) => r.verdict === "pass" || r.verdict === "alt").length / choice.length;
  console.log(`Release gate: ${Math.round(rate * 100)}% now, ${Math.round(baseline.passRate * 100)}% at the last accepted release.`);
  if (rate < baseline.passRate) {
    console.error("BLOCKED: the tool-choice pass rate dropped. Fix the descriptions (or the regression) before releasing.");
    process.exitCode = 1;
  }
}
if (choice.length && choice.filter((r) => r.verdict === "pass" || r.verdict === "alt").length / choice.length < 0.9) process.exitCode = 1;
