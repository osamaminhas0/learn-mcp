// npm run evals [-- --only S01,M03] [--gate]
//
// The automated tool-choice eval for Stockroom Inventory. For each of the 25 prompts
// in evals/cases.json it asks a real model, through Claude Code (`claude -p`) on a
// Claude plan, which Stockroom tool it would call first, and grades that choice
// against the case's `expect` tool (or an acceptable `also` tool). It needs no API key:
// this fork has no Claude API credits, which is why the manual pass in Claude and
// ChatGPT (evals/MANUAL-PASS.md) is still the release record.
//
// Nothing runs on the server: Claude Code approves no tool (scripts/claude-code.ts),
// so the first call the model tries is read and refused. That makes the confirmation
// prompts (M06, M08, M10) safe to include, and nothing in the company changes.
//
// The model sees the real tools/list of STAGING, signed in as a fresh throwaway user
// (a company of its own, as an admin), the same user the release gate signs in as.
// Each prompt gets a chat of its own, so this is stricter than the manual pass: the
// follow-ups (S10, M04, M05: "that import", "that order") have nothing to refer to, and
// the model often looks at the stock before it writes. See NOTES for the first result.
//
// One-time setup: `claude auth login` in your own terminal.
// Optional, in the git-ignored .env: EVAL_SERVER_URL (default staging), EVAL_MODEL
// (default claude-opus-5-5), EVAL_EFFORT (default low), EVAL_CONCURRENCY (default 3).
//
// --gate exits 1 when the pass rate (passes plus acceptable alternatives) is below
// evals/release-baseline.json, so `npm run release:gate -- --runner=claude-code` can use it.
//
// Writes evals/results/automated-<date>-claude-code.md and .json, and prints the table.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { askClaudeCode } from "./claude-code.ts";
import { readEnvFile } from "./migrations.ts";
import { throwawayUser } from "./remote-client.ts";

interface EvalCase {
  id: string;
  role: "staff" | "manager";
  prompt: string;
  expect: string;
  also?: string[];
}
type Verdict = "pass" | "alt" | "wrong_tool" | "no_tool" | "error";
interface Row {
  id: string;
  expected: string;
  chosen: string;
  verdict: Verdict;
  note: string;
}

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url).href);
const argv = process.argv.slice(2);
const setting = (key: string, fallback: string) => process.env[key] ?? readEnvFile(key) ?? fallback;
const SERVER = setting("EVAL_SERVER_URL", "https://learn-mcp-step-21-staging.osama-minhas-3.workers.dev").replace(/\/$/, "");
const MODEL = setting("EVAL_MODEL", "claude-opus-5-5");
const EFFORT = setting("EVAL_EFFORT", "low");
const CONCURRENCY = Math.max(1, Number(setting("EVAL_CONCURRENCY", "3")));

const { cases: allCases } = JSON.parse(readFileSync(here("../evals/cases.json"), "utf8")) as { cases: EvalCase[] };
const onlyAt = argv.indexOf("--only");
const only = onlyAt >= 0 ? new Set(argv[onlyAt + 1].split(",")) : null;
const cases = only ? allCases.filter((c) => only.has(c.id)) : allCases;
if (!cases.length) {
  console.error("No cases match --only.");
  process.exit(1);
}

const today = new Date().toISOString().slice(0, 10);
// A chat assistant's prompt, not a coding agent's: the model should act as it would in Claude or ChatGPT.
const SYSTEM = `You are the assistant of a small Pakistani grocery distributor, connected to Stockroom Inventory, the company's stock, supplier and purchase-order system. Use the Stockroom tools to answer from the company's real records or to do what the user asks. Today is ${today}.`;
const roleLine = (c: EvalCase) => (c.role === "manager" ? "(I'm the manager here.)" : "(I work in the stockroom.)");

function grade(c: EvalCase, chosen: string | null): { verdict: Verdict; note: string } {
  if (!chosen) return { verdict: "no_tool", note: "answered without calling a Stockroom tool" };
  if (chosen === c.expect) return { verdict: "pass", note: "" };
  if (c.also?.includes(chosen)) return { verdict: "alt", note: `acceptable instead of ${c.expect}` };
  return { verdict: "wrong_tool", note: `expected ${c.expect}` };
}

const { token } = await throwawayUser(SERVER, "eval");
console.log(`${cases.length} cases on ${SERVER} through Claude Code; model ${MODEL}, effort ${EFFORT}.`);
const rows: Row[] = new Array(cases.length);
let next = 0;
async function worker() {
  while (next < cases.length) {
    const i = next++;
    const c = cases[i];
    const outcome = await askClaudeCode(`${roleLine(c)} ${c.prompt}`, { server: SERVER, token, model: MODEL, effort: EFFORT, system: SYSTEM, allow: [] });
    const chosen = outcome.calls[0]?.name ?? null;
    const { verdict, note } = !chosen && outcome.error ? { verdict: "error" as Verdict, note: outcome.error } : grade(c, chosen);
    rows[i] = { id: c.id, expected: c.expect, chosen: chosen ?? "-", verdict, note };
    process.stdout.write(verdict === "pass" || verdict === "alt" ? "." : "x");
  }
}
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, cases.length) }, worker));
process.stdout.write("\n");

const passed = rows.filter((r) => r.verdict === "pass" || r.verdict === "alt").length;
const rate = passed / rows.length;
const baseline = (JSON.parse(readFileSync(here("../evals/release-baseline.json"), "utf8")) as { passRate: number }).passRate;
const table = ["| Case | Expected | Chosen | Verdict | Note |", "| --- | --- | --- | --- | --- |", ...rows.map((r) => `| ${r.id} | \`${r.expected}\` | \`${r.chosen}\` | ${r.verdict} | ${r.note.replace(/\|/g, "/")} |`)].join("\n");
const summary = `${passed}/${rows.length} passed (${Math.round(rate * 100)}%), baseline ${Math.round(baseline * 100)}%`;
const header = `# Automated eval run, ${today} (Claude Code)\n\nServer \`${SERVER}\`, model \`${MODEL}\` (effort ${EFFORT}). ${summary}. Run through Claude Code (\`claude -p\`) on a Claude plan, with Claude Code's own tools off and this server as its only MCP server; no tool was approved, so the first call the model tried is graded and nothing ran.\n\n"alt" means the model chose a tool listed in the case's \`also\`.\n\n`;
const name = `automated-${today}-claude-code`;
mkdirSync(here("../evals/results"), { recursive: true });
writeFileSync(here(`../evals/results/${name}.md`), header + table + "\n");
writeFileSync(here(`../evals/results/${name}.json`), JSON.stringify({ date: today, runner: "claude-code", server: SERVER, model: MODEL, effort: EFFORT, passed, total: rows.length, rows }, null, 2) + "\n");
console.log("\n" + table + "\n");
console.log(`${summary}. Written to evals/results/${name}.md and .json.`);
if (argv.includes("--gate") && rate < baseline) {
  console.error(`BLOCKED: the pass rate ${Math.round(rate * 100)}% is below the baseline ${Math.round(baseline * 100)}%.`);
  process.exit(1);
}
