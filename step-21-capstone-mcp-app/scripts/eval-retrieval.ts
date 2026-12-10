// npm run eval:retrieval [-- --test] [--sweep] [--update-baseline]
//
// Measures search_supplier_terms with the fixed question set in
// evals/retrieval.json (book lesson 19.16): each question must return its
// expected rule in the top three, or abstain when it should.
//
// It ranks the passages of terms/*.md in memory with the same cosine similarity
// pgvector computes for `1 - (embedding <=> question)` and the same threshold the
// Worker uses (src/embed.ts), so it needs no database and runs in CI.
//
//   (default)          bge-m3 on Workers AI, through your `wrangler login`
//   --test             the offline test embedder (what CI runs: no network, no login)
//   --sweep            also show how the numbers change with the threshold
//   --update-baseline  save these numbers as the new floor in evals/baseline.json
//
// Exits 1 if found-in-top-three or correct abstentions drop below the baseline
// saved for this embedder, so a worse change fails the build.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cosine, splitRules, testEmbedder, workersAiEmbedder, type Embedder } from "../src/embed.ts";

interface Question {
  id: string;
  question: string;
  expect: { document: string; line: number } | "abstain";
}
interface Scores {
  foundTop3: number;
  answerable: number;
  top1: number;
  abstainedCorrectly: number;
  offTopic: number;
  falseAbstentions: number;
}

const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url).href);
const set = JSON.parse(readFileSync(root("evals/retrieval.json"), "utf8")) as { documentsDir: string; questions: Question[] };
const BASELINE_FILE = root("evals/baseline.json");

type Ranked = { q: Question; top: { document: string; line: number; similarity: number }[] };

async function rank(embedder: Embedder): Promise<Ranked[]> {
  const passages: { document: string; line: number; text: string }[] = [];
  for (const file of readdirSync(root(set.documentsDir)).filter((f) => f.endsWith(".md")).sort()) {
    for (const r of splitRules(readFileSync(root(`${set.documentsDir}/${file}`), "utf8")).rules) passages.push({ document: file.replace(/\.md$/, ""), line: r.line, text: r.content });
  }
  const pVectors = await embedder.embed(passages.map((p) => p.text));
  const qVectors = await embedder.embed(set.questions.map((q) => q.question));
  return set.questions.map((q, i) => ({
    q,
    top: passages
      .map((p, j) => ({ document: p.document, line: p.line, similarity: cosine(qVectors[i], pVectors[j]) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3),
  }));
}

function passed(q: Question, top: Ranked["top"], threshold: number): boolean {
  const kept = top.filter((t) => t.similarity >= threshold);
  if (q.expect === "abstain") return kept.length === 0;
  const want = q.expect;
  return kept.some((t) => t.document === want.document && t.line === want.line);
}

function score(ranked: Ranked[], threshold: number): Scores {
  const s: Scores = { foundTop3: 0, answerable: 0, top1: 0, abstainedCorrectly: 0, offTopic: 0, falseAbstentions: 0 };
  for (const { q, top } of ranked) {
    const kept = top.filter((t) => t.similarity >= threshold);
    if (q.expect === "abstain") {
      s.offTopic++;
      if (kept.length === 0) s.abstainedCorrectly++;
      continue;
    }
    s.answerable++;
    if (kept.length === 0) s.falseAbstentions++;
    if (passed(q, top, threshold)) s.foundTop3++;
    if (kept[0]?.document === q.expect.document && kept[0]?.line === q.expect.line) s.top1++;
  }
  return s;
}

const useTest = process.argv.includes("--test");
let dispose = async () => {};
let embedder: Embedder;
if (useTest) {
  embedder = testEmbedder();
} else {
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy<{ AI: Ai }>({ configPath: "scripts/wrangler.ai.jsonc", remoteBindings: true });
  embedder = workersAiEmbedder(proxy.env.AI);
  dispose = () => proxy.dispose();
}

try {
  const ranked = await rank(embedder);
  console.log(`Embedder: ${embedder.name}. Threshold ${embedder.threshold}.\n`);
  for (const { q, top } of ranked) {
    const want = q.expect === "abstain" ? "abstain" : `${q.expect.document} rule ${q.expect.line}`;
    const got = top.map((t) => `${t.document}#${t.line} ${t.similarity.toFixed(3)}`).join(", ");
    console.log(`${passed(q, top, embedder.threshold) ? "PASS" : "FAIL"}  ${q.id.padEnd(6)} want ${want.padEnd(26)} top 3: ${got}`);
  }
  const s = score(ranked, embedder.threshold);
  console.log(
    `\nFound in top three: ${s.foundTop3}/${s.answerable}. First result right: ${s.top1}/${s.answerable}. ` +
      `Correct abstentions: ${s.abstainedCorrectly}/${s.offTopic}. Wrong abstentions: ${s.falseAbstentions}.`,
  );

  if (process.argv.includes("--sweep")) {
    console.log("\nthreshold  found-top-3  correct-abstain  wrong-abstain");
    for (let t = 0.3; t <= 0.801; t += 0.025) {
      const x = score(ranked, t);
      console.log(`${t.toFixed(3).padStart(9)}  ${`${x.foundTop3}/${x.answerable}`.padStart(11)}  ${`${x.abstainedCorrectly}/${x.offTopic}`.padStart(15)}  ${String(x.falseAbstentions).padStart(13)}`);
    }
  }

  const baselines: Record<string, Scores> = (() => {
    try {
      return JSON.parse(readFileSync(BASELINE_FILE, "utf8"));
    } catch {
      return {};
    }
  })();
  if (process.argv.includes("--update-baseline")) {
    baselines[embedder.name] = s;
    writeFileSync(BASELINE_FILE, JSON.stringify(baselines, null, 2) + "\n");
    console.log(`\nSaved as the ${embedder.name} baseline in evals/baseline.json.`);
  } else if (baselines[embedder.name]) {
    const b = baselines[embedder.name];
    const drops = (["foundTop3", "abstainedCorrectly"] as const).filter((k) => s[k] < b[k]);
    if (drops.length) {
      console.error(`\nRetrieval got worse than the ${embedder.name} baseline: ${drops.map((k) => `${k} ${s[k]} < ${b[k]}`).join(", ")}.`);
      process.exitCode = 1;
    } else {
      console.log(`\nAt or above the ${embedder.name} baseline.`);
    }
  } else {
    console.log(`\nNo ${embedder.name} baseline yet: run again with --update-baseline to save one.`);
  }
} finally {
  await dispose();
}
