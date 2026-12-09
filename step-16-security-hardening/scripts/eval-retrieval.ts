// npm run eval:retrieval [-- --test] [--sweep] [--update-baseline]
//
// Measures retrieval with the fixed question set in evals/retrieval.json (book
// lesson 19.16). Each question is asked against ITS company's policy set only,
// exactly as search_sales_policy is scoped to one company, and must return its
// expected rule in the top three, or abstain when it should.
//
// It ranks passages in memory with the same cosine similarity pgvector computes
// for `1 - (embedding <=> question)`, and the same threshold the Worker uses
// (src/embed.ts), so it needs no database and runs in CI.
//
//   (default)          bge-m3 on Workers AI, through your `wrangler login`
//   --test             the offline test embedder (what CI runs: no network, no login)
//   --sweep            also show how found-in-top-three and abstentions change with the threshold
//   --update-baseline  save these numbers as the new floor in evals/baseline.json
//
// Exits 1 if found-in-top-three, correct abstentions or products found drop below
// the baseline saved for this embedder, so a worse change fails the build.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cosine, splitRules, testEmbedder, workersAiEmbedder, type Embedder } from "../src/embed.ts";

interface Question {
  id: string;
  set: "standard" | "enterprise";
  question: string;
  expect: { document: string; line: number } | "abstain";
}
interface ProductQuestion {
  id: string;
  query: string;
  /** The product that should come back, or null when nothing should (no such product). */
  expect: string | null;
}
interface Passage {
  document: string;
  line: number;
  text: string;
  vector: number[];
}
interface Scores {
  foundTop3: number;
  answerable: number;
  top1: number;
  abstainedCorrectly: number;
  offTopic: number;
  falseAbstentions: number;
  productsFound: number;
  products: number;
}

const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url).href);
const set = JSON.parse(readFileSync(root("evals/retrieval.json"), "utf8")) as { policySets: Record<string, string>; questions: Question[]; products: ProductQuestion[] };
const BASELINE_FILE = root("evals/baseline.json");

/** The sample products' descriptions, read from migration 0008 so there is one copy. */
function sampleProducts(): { name: string; description: string }[] {
  const sql = readFileSync(root("db/migrations/0008_pgvector_policies.sql"), "utf8");
  return [...sql.matchAll(/\('((?:[^']|'')+)', '((?:[^']|'')+)'\)/g)].map((m) => ({ name: m[1].replace(/''/g, "'"), description: m[2].replace(/''/g, "'") }));
}

async function loadPassages(embedder: Embedder, dir: string): Promise<Passage[]> {
  const passages: Omit<Passage, "vector">[] = [];
  for (const file of readdirSync(root(dir)).filter((f) => f.endsWith(".md")).sort()) {
    const { rules } = splitRules(readFileSync(root(`${dir}/${file}`), "utf8"));
    for (const r of rules) passages.push({ document: file.replace(/\.md$/, ""), line: r.line, text: r.content });
  }
  const vectors = await embedder.embed(passages.map((p) => p.text));
  return passages.map((p, i) => ({ ...p, vector: vectors[i] }));
}

interface Ranked {
  q: Question;
  top: { document: string; line: number; similarity: number }[];
}

async function rank(embedder: Embedder): Promise<{ ranked: Ranked[]; productRanks: { q: ProductQuestion; top: { name: string; similarity: number }[] }[] }> {
  const bySet: Record<string, Passage[]> = {};
  for (const [name, dir] of Object.entries(set.policySets)) bySet[name] = await loadPassages(embedder, dir);
  const qVectors = await embedder.embed(set.questions.map((q) => q.question));
  const ranked = set.questions.map((q, i) => ({
    q,
    top: bySet[q.set]
      .map((p) => ({ document: p.document, line: p.line, similarity: cosine(qVectors[i], p.vector) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3),
  }));
  const products = sampleProducts();
  const pVectors = await embedder.embed(products.map((p) => p.description));
  const queryVectors = await embedder.embed(set.products.map((p) => p.query));
  const productRanks = set.products.map((q, i) => ({
    q,
    top: products
      .map((p, j) => ({ name: p.name, similarity: cosine(queryVectors[i], pVectors[j]) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3),
  }));
  return { ranked, productRanks };
}

function score(ranked: Ranked[], productRanks: Awaited<ReturnType<typeof rank>>["productRanks"], threshold: number, productThreshold: number): Scores {
  const s: Scores = { foundTop3: 0, answerable: 0, top1: 0, abstainedCorrectly: 0, offTopic: 0, falseAbstentions: 0, productsFound: 0, products: productRanks.length };
  for (const { q, top } of ranked) {
    const kept = top.filter((t) => t.similarity >= threshold);
    if (q.expect === "abstain") {
      s.offTopic++;
      if (kept.length === 0) s.abstainedCorrectly++;
      continue;
    }
    const want = q.expect;
    s.answerable++;
    if (kept.length === 0) s.falseAbstentions++;
    if (kept.some((t) => t.document === want.document && t.line === want.line)) s.foundTop3++;
    if (kept[0]?.document === want.document && kept[0]?.line === want.line) s.top1++;
  }
  for (const { q, top } of productRanks) if (productOk(q, top, productThreshold)) s.productsFound++;
  return s;
}

const fmt = (n: number) => n.toFixed(3);

/** Right when the expected product is kept, or when nothing is kept for a product we don't sell. */
function productOk(q: ProductQuestion, top: { name: string; similarity: number }[], threshold: number): boolean {
  const kept = top.filter((t) => t.similarity >= threshold);
  return q.expect === null ? kept.length === 0 : kept.some((t) => t.name === q.expect);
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
  const { ranked, productRanks } = await rank(embedder);
  console.log(`Embedder: ${embedder.name}. Policy threshold ${embedder.policyThreshold}, product threshold ${embedder.productThreshold}.\n`);
  for (const { q, top } of ranked) {
    const want = q.expect === "abstain" ? "abstain" : `${q.expect.document} rule ${q.expect.line}`;
    const got = top.map((t) => `${t.document}#${t.line} ${fmt(t.similarity)}`).join(", ");
    const kept = top.filter((t) => t.similarity >= embedder.policyThreshold);
    const ok = q.expect === "abstain" ? kept.length === 0 : kept.some((t) => q.expect !== "abstain" && t.document === q.expect.document && t.line === q.expect.line);
    console.log(`${ok ? "PASS" : "FAIL"}  ${q.id.padEnd(6)} want ${want.padEnd(20)} top 3: ${got}`);
  }
  for (const { q, top } of productRanks) {
    const ok = productOk(q, top, embedder.productThreshold);
    console.log(`${ok ? "PASS" : "FAIL"}  ${q.id.padEnd(6)} want ${(q.expect ?? "nothing").padEnd(24)} top 3: ${top.map((t) => `${t.name} ${fmt(t.similarity)}`).join(", ")}`);
  }

  const s = score(ranked, productRanks, embedder.policyThreshold, embedder.productThreshold);
  console.log(
    `\nFound in top three: ${s.foundTop3}/${s.answerable}. First result right: ${s.top1}/${s.answerable}. ` +
      `Correct abstentions: ${s.abstainedCorrectly}/${s.offTopic}. Wrong abstentions: ${s.falseAbstentions}. Products found: ${s.productsFound}/${s.products}.`,
  );

  if (process.argv.includes("--sweep")) {
    console.log("\nthreshold  found-top-3  correct-abstain  wrong-abstain");
    for (let t = 0.3; t <= 0.801; t += 0.05) {
      const x = score(ranked, productRanks, t, embedder.productThreshold);
      console.log(`${t.toFixed(2).padStart(9)}  ${`${x.foundTop3}/${x.answerable}`.padStart(11)}  ${`${x.abstainedCorrectly}/${x.offTopic}`.padStart(15)}  ${String(x.falseAbstentions).padStart(13)}`);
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
    const drops = (["foundTop3", "abstainedCorrectly", "productsFound"] as const).filter((k) => s[k] < b[k]);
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
