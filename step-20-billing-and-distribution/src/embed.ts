// Embeddings: turning text into 1,024 numbers so that texts with similar MEANING
// end up close together. This file has no Workers-only imports, so the Worker,
// the tests and the scripts on your machine (npm run embed, npm run eval:retrieval)
// all use the same embedders, the same splitter and the same thresholds.

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

export interface Embedder {
  /** "bge-m3" or "test", reported in eval results. */
  name: string;
  embed(texts: string[]): Promise<number[][]>;
  /**
   * Cosine similarity at or above which a passage counts as an answer. Below it
   * the search abstains. Tuned per embedder with evals/retrieval.json (NOTES.md).
   */
  policyThreshold: number;
  /** The same, for product descriptions (short texts score differently). */
  productThreshold: number;
}

/** Throws unless every vector is a list of exactly 1,024 finite numbers. */
export function checkVectors(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`The embedding model returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${expected} texts.`);
  }
  for (const v of vectors) {
    if (!Array.isArray(v) || v.length !== EMBEDDING_DIMENSIONS || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new Error(`The embedding model returned a vector that isn't ${EMBEDDING_DIMENSIONS} numbers. Check the model name: questions and passages must use the same model.`);
    }
  }
  return vectors as number[][];
}

/** The real model, through a Workers AI binding (the Worker's env.AI, or the scripts' proxy). */
export function workersAiEmbedder(ai: Ai): Embedder {
  return {
    name: "bge-m3",
    // From npm run eval:retrieval -- --sweep (NOTES.md): every answerable question
    // scored 0.60 or more for its rule, every off-topic one 0.53 or less. 0.57 sits
    // in that gap, a little nearer the off-topic side, because a wrong abstention
    // ("ask a manager") costs less than a wrong citation.
    policyThreshold: 0.57,
    productThreshold: 0.5,
    async embed(texts) {
      const out: number[][] = [];
      // Small batches keep each request well inside the model's input limits.
      for (let i = 0; i < texts.length; i += 50) {
        const batch = texts.slice(i, i + 50);
        const result = (await ai.run(EMBEDDING_MODEL, { text: batch })) as { data?: unknown };
        out.push(...checkVectors(result.data, batch.length));
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// The deterministic test embedder: no network, no account, same answer every
// time, so unit tests and CI can run anywhere. It only "understands" shared
// words (hashed into the 1,024 slots), not meaning, so it is a stand-in for
// checking the plumbing and catching regressions, never for measuring quality.

const STOPWORDS = new Set(
  "a an and are as at be by can do does for from get has have how i if in into is it its may my no not of on or our than that the their them then there they this to up us we what when where which who will with without you your".split(" "),
);

/** Lower-case words, stop words dropped, a crude stem so "returns" matches "return". */
export function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !STOPWORDS.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w));
}

function hash(text: string): number {
  // FNV-1a, 32-bit.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function testEmbedVector(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const words = tokens(text);
  const features = [...words, ...words.slice(1).map((w, i) => `${words[i]} ${w}`)];
  for (const f of features) {
    const h = hash(f);
    v[h % EMBEDDING_DIMENSIONS] += h & 0x80000000 ? -1 : 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((n) => n / norm);
}

export function testEmbedder(): Embedder {
  return {
    name: "test",
    policyThreshold: 0.2,
    productThreshold: 0.2,
    async embed(texts) {
      return checkVectors(texts.map(testEmbedVector), texts.length);
    },
  };
}

// ---------------------------------------------------------------------------

/** pgvector's text form, sent as a query parameter with a ::vector cast. */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

/** Cosine similarity of two vectors (1 = same direction). Used by the eval script. */
export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

export interface PolicyRule {
  line: number;
  content: string;
}

export const MAX_RULES = 50;
export const MAX_DOCUMENT_CHARS = 20_000;

/**
 * Splits a policy document into one passage per numbered rule ("1. ...", "2) ...").
 * A rule is the right size for a passage: small enough to match one question,
 * whole enough to quote. Lines that continue a rule are joined to it.
 */
export function splitRules(document: string): { title: string | null; rules: PolicyRule[] } {
  let title: string | null = null;
  const rules: PolicyRule[] = [];
  for (const raw of document.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.match(/^#+\s+(.+)$/);
    if (heading) {
      title ??= heading[1].trim();
      continue;
    }
    const rule = line.match(/^(\d{1,3})[.)]\s+(.+)$/);
    if (rule) rules.push({ line: Number(rule[1]), content: rule[2].trim() });
    else if (rules.length) rules[rules.length - 1].content += ` ${line}`;
  }
  return { title, rules };
}
