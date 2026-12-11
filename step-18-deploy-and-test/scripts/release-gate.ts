// npm run release:gate                      may the code on staging go to production?
// npm run release:gate -- --record claude=30/30 chatgpt=29/30
//                                           record a manual pass you just ran on STAGING
// npm run release:gate -- --accept          after a release: raise the baseline to its pass rate
//
// The step 18 eval gate, run by CI before the production job and by hand before a
// manual release. It blocks the release when the model's tool choice got worse.
//
// Automated (ANTHROPIC_API_KEY is set, in .env or as a CI secret): runs the step 17
// eval set against STAGING (`npm run evals -- --staging --gate`), which fails when the
// pass rate is below evals/release-baseline.json.
//
// Automated without an API key (`-- --runner=claude-code`, or EVAL_RUNNER=claude-code
// in .env): the same eval set against staging through Claude Code on a Claude plan
// (scripts/claude-code.ts), with the same baseline. Local only: CI has no Claude login.
//
// Manual (no API key): the 30 prompts of evals/MANUAL-PASS.md, run by hand in Claude
// and in ChatGPT against staging and recorded with --record. The gate then checks that
//   - every client's pass rate is at least the baseline, and
//   - the record still describes what staging serves. A model chooses tools from
//     tools/list alone (names, descriptions, input schemas, annotations, widget links),
//     so the record keeps a fingerprint of staging's tools/list. Any change to a tool,
//     a description, a schema or a widget link changes the fingerprint and blocks the
//     release until the pass is run again; a change that tools/list doesn't show (a
//     log field, a header) leaves the earlier pass valid.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readEnvFile } from "./migrations.ts";
import { throwawayUser } from "./remote-client.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url).href);
const argv = process.argv.slice(2);
const RECORD = here("../evals/staging-pass.json");
const BASELINE = here("../evals/release-baseline.json");
const STAGING = process.env.STAGING_URL ?? "https://learn-mcp-step-18-staging.osama-minhas-2.workers.dev";

interface Rate { passed: number; total: number }
interface StagingPass { date: string; server: string; toolsFingerprint: string; tools: number; clients: Record<string, Rate>; note?: string }
interface Baseline { passRate: number; acceptedAt: string; note?: string }

/** JSON with object keys sorted at every level, so the same tools always hash the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Fingerprint of the tools/list a signed-in user of staging sees: what the model chooses from. */
async function toolsFingerprint(): Promise<{ hash: string; count: number }> {
  const { client, token } = await throwawayUser(STAGING, "release-gate");
  const { status, body } = await client.mcp(token, "tools/list");
  if (status !== 200 || !body?.result) throw new Error(`tools/list on staging failed (HTTP ${status}).`);
  const tools = (body.result as { tools: { name: string }[] }).tools.sort((x, y) => x.name.localeCompare(y.name));
  return { hash: createHash("sha256").update(canonical(tools)).digest("hex"), count: tools.length };
}
const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;
const pct = (r: Rate) => Math.round((100 * r.passed) / r.total);

if (argv.includes("--record")) {
  const clients: Record<string, Rate> = {};
  for (const arg of argv.filter((a) => /^[a-z]+=\d+\/\d+$/.test(a))) {
    const [name, score] = arg.split("=");
    const [passed, total] = score.split("/").map(Number);
    if (passed > total || total === 0) throw new Error(`Bad score ${arg}`);
    clients[name] = { passed, total };
  }
  if (!clients.claude || !clients.chatgpt) {
    console.error("Give both clients, e.g. --record claude=30/30 chatgpt=29/30 (passes, including acceptable alternatives).");
    process.exit(1);
  }
  const noteAt = argv.indexOf("--note");
  const { hash, count } = await toolsFingerprint();
  const record: StagingPass = { date: new Date().toISOString().slice(0, 10), server: STAGING, toolsFingerprint: hash, tools: count, clients, ...(noteAt >= 0 ? { note: argv[noteAt + 1] } : {}) };
  writeFileSync(RECORD, JSON.stringify(record, null, 2) + "\n");
  console.log(`Recorded: Claude ${pct(clients.claude)}%, ChatGPT ${pct(clients.chatgpt)}% against staging's ${count} tools. Commit evals/staging-pass.json with the release.`);
  process.exit(0);
}

const baseline = readJson<Baseline>(BASELINE);

if (argv.includes("--accept")) {
  const record = readJson<StagingPass>(RECORD);
  const lowest = Math.min(...Object.values(record.clients).map((r) => r.passed / r.total));
  const passRate = Math.max(baseline.passRate, lowest);
  writeFileSync(BASELINE, JSON.stringify({ ...baseline, passRate, acceptedAt: record.date, note: `Raised from the manual pass on staging, ${record.date}.` }, null, 2) + "\n");
  console.log(`Baseline is now ${Math.round(100 * passRate)}%.`);
  process.exit(0);
}

const apiKey = process.env.ANTHROPIC_API_KEY || readEnvFile("ANTHROPIC_API_KEY");
const runner = argv.find((a) => a.startsWith("--runner="))?.slice("--runner=".length) ?? process.env.EVAL_RUNNER ?? readEnvFile("EVAL_RUNNER");
if (apiKey || runner === "claude-code") {
  const viaClaudeCode = !apiKey;
  console.log(`Release gate, automated: the step 17 eval set against staging${viaClaudeCode ? ", through Claude Code" : ""}.`);
  const run = spawnSync(process.execPath, [here("evals.ts"), "--staging", "--gate", ...(viaClaudeCode ? ["--runner=claude-code"] : [])], { stdio: "inherit", env: { ...process.env, ...(apiKey ? { ANTHROPIC_API_KEY: apiKey } : {}) } });
  process.exit(run.status ?? 1);
}

console.log("Release gate, manual: no ANTHROPIC_API_KEY, so the recorded manual pass on staging decides.");
let record: StagingPass;
try {
  record = readJson<StagingPass>(RECORD);
} catch {
  console.error("BLOCKED: no evals/staging-pass.json. Run the prompts in evals/MANUAL-PASS.md on staging, then npm run release:gate -- --record claude=N/30 chatgpt=N/30.");
  process.exit(1);
}
const now = await toolsFingerprint();
const stale = now.hash !== record.toolsFingerprint;
const low = Object.entries(record.clients).filter(([, r]) => r.passed / r.total < baseline.passRate);
for (const [name, r] of Object.entries(record.clients)) console.log(`  ${name}: ${r.passed}/${r.total} (${pct(r)}%), baseline ${Math.round(baseline.passRate * 100)}%`);
console.log(`  staging tools/list: ${now.count} tools, fingerprint ${now.hash.slice(0, 12)}; recorded ${record.toolsFingerprint.slice(0, 12)} on ${record.date}`);
if (stale) console.error("BLOCKED: staging's tools/list changed after the manual pass (a tool, description, schema or widget link). Run the pass again on staging and record it.");
if (low.length) console.error(`BLOCKED: the pass rate dropped in ${low.map(([n]) => n).join(" and ")}.`);
if (stale || low.length) process.exit(1);
console.log(`PASSED: the manual pass of ${record.date} matches what staging serves and meets the baseline.`);
