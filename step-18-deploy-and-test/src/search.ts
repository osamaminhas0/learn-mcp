import type { Client } from "pg";
import { ToolProblem } from "./db";
import { MAX_DOCUMENT_CHARS, MAX_RULES, splitRules, toVectorLiteral, type Embedder } from "./embed";

// Search by meaning. Every function runs INSIDE forTenant (db.ts), so the
// company is set for the transaction and row-level security is the second wall;
// each query also filters on org_id = $1 itself. $1 always comes from the
// verified tenant context, never from tool input.

export interface PolicyHit {
  document: string;
  title: string;
  line: number;
  text: string;
  similarity: number;
}

export interface PolicySearch {
  passages: PolicyHit[];
  abstained: boolean;
  /** The best similarity seen, even when it was below the threshold (useful for tuning). */
  bestSimilarity: number | null;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The three passages nearest to the question, from each document's newest version. */
export async function searchPolicies(db: Client, orgId: string, questionVector: number[], threshold: number): Promise<PolicySearch> {
  const { rows } = await db.query<{ document_id: string; title: string; line: number; content: string; similarity: number }>(
    `WITH latest AS (
       SELECT document_id, max(version) AS version FROM policy_documents WHERE org_id = $1 GROUP BY document_id
     )
     SELECT p.document_id, d.title, p.line, p.content, 1 - (p.embedding <=> $2::vector) AS similarity
       FROM policy_passages p
       JOIN latest l ON l.document_id = p.document_id AND l.version = p.version
       JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id AND d.version = p.version
      WHERE p.org_id = $1 AND p.embedding IS NOT NULL
      ORDER BY p.embedding <=> $2::vector
      LIMIT 3`,
    [orgId, toVectorLiteral(questionVector)],
  );
  const hits = rows.map((r) => ({ document: r.document_id, title: r.title, line: r.line, text: r.content, similarity: round(Number(r.similarity)) }));
  const passages = hits.filter((h) => h.similarity >= threshold);
  return { passages, abstained: passages.length === 0, bestSimilarity: hits[0]?.similarity ?? null };
}

export interface ProductHit {
  product: string;
  description: string;
  list_price: number;
  similarity: number;
}

/** Products whose descriptions are nearest in meaning to what the user described. */
export async function findProducts(db: Client, orgId: string, queryVector: number[], threshold: number, limit: number): Promise<ProductHit[]> {
  const { rows } = await db.query<{ name: string; description: string; list_price: string; similarity: number }>(
    `SELECT name, description, list_price, 1 - (description_embedding <=> $2::vector) AS similarity
       FROM products
      WHERE org_id = $1 AND description_embedding IS NOT NULL
      ORDER BY description_embedding <=> $2::vector
      LIMIT $3`,
    [orgId, toVectorLiteral(queryVector), limit],
  );
  return rows
    .map((r) => ({ product: r.name, description: r.description, list_price: Number(r.list_price), similarity: round(Number(r.similarity)) }))
    .filter((h) => h.similarity >= threshold);
}

export interface AddedDocument {
  document: string;
  title: string;
  version: number;
  rules: number;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Checks a document before anything is embedded or stored. Throws ToolProblem. */
export function parseDocument(content: string): { title: string | null; rules: { line: number; content: string }[] } {
  if (content.length > MAX_DOCUMENT_CHARS) throw new ToolProblem(`That document is ${content.length} characters; the limit is ${MAX_DOCUMENT_CHARS}. Split it into several documents.`);
  const parsed = splitRules(content);
  if (!parsed.rules.length) throw new ToolProblem('No numbered rules found. Write the policy as numbered rules, one per line: "1. ...", "2. ...".');
  if (parsed.rules.length > MAX_RULES) throw new ToolProblem(`That document has ${parsed.rules.length} rules; the limit is ${MAX_RULES}. Split it into several documents.`);
  const lines = parsed.rules.map((r) => r.line);
  if (new Set(lines).size !== lines.length) throw new ToolProblem("Two rules have the same number. Number each rule once.");
  if (parsed.rules.some((r) => r.content.length > 2000)) throw new ToolProblem("One rule is longer than 2,000 characters. Split it into smaller rules.");
  return parsed;
}

/**
 * Stores a NEW version of a document with one embedded passage per rule, in the
 * caller's transaction, so the document and all its passages appear together or
 * not at all. Searches read only the newest version, which replaces the old one.
 * Embedding happens BEFORE the transaction opens (see server.ts).
 */
export async function addPolicyDocument(
  db: Client,
  orgId: string,
  userId: string,
  documentId: string,
  title: string,
  content: string,
  rules: { line: number; content: string }[],
  vectors: number[][],
): Promise<AddedDocument> {
  const hash = await sha256(content);
  const { rows } = await db.query<{ version: number; content_hash: string }>(
    "SELECT version, content_hash FROM policy_documents WHERE org_id = $1 AND document_id = $2 ORDER BY version DESC LIMIT 1",
    [orgId, documentId],
  );
  const current = rows[0];
  // The same text again changes nothing: no new version.
  if (current && current.content_hash === hash) return { document: documentId, title, version: current.version, rules: rules.length };
  const version = (current?.version ?? 0) + 1;
  await db.query(
    "INSERT INTO policy_documents (org_id, document_id, version, title, content_hash, created_by) VALUES ($1, $2, $3, $4, $5, $6)",
    [orgId, documentId, version, title, hash, userId],
  );
  for (let i = 0; i < rules.length; i++) {
    await db.query(
      "INSERT INTO policy_passages (org_id, document_id, version, line, content, embedding) VALUES ($1, $2, $3, $4, $5, $6::vector)",
      [orgId, documentId, version, rules[i].line, rules[i].content, toVectorLiteral(vectors[i])],
    );
  }
  return { document: documentId, title, version, rules: rules.length };
}

/** Embeds texts, turning a model failure into a message the model can act on. */
export async function embedOrExplain(embedder: Embedder, texts: string[]): Promise<number[][]> {
  try {
    return await embedder.embed(texts);
  } catch (error) {
    console.error(JSON.stringify({ event: "embedding_failed", embedder: embedder.name, error: (error as Error).name }));
    throw new ToolProblem("The search model could not be reached just now. Try again in a moment.");
  }
}
