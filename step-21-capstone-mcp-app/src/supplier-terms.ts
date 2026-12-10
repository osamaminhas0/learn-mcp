import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant, ToolProblem } from "./db";
import { MAX_DOCUMENT_CHARS, MAX_RULES, splitRules, testEmbedder, toVectorLiteral, workersAiEmbedder, type Embedder } from "./embed";
import { findSupplier } from "./purchase-orders";
import type { TenantContext } from "./tenant";

// Supplier terms, searchable by meaning. A document is a supplier's numbered
// rules; each rule is one passage with a bge-m3 embedding. A search returns at
// most three passages at or above the embedder's threshold, each cited as
// supplier, document and rule number, or abstains. Every query runs inside
// forTenant and also filters on org_id = $1 from the verified context.

/** The embedder for this Worker: bge-m3 on Workers AI, or the offline one the tests set. */
export function embedder(): Embedder {
  // A string, not the literal type wrangler infers from wrangler.jsonc: the tests override it.
  return (env.EMBEDDER as string) === "test" ? testEmbedder() : workersAiEmbedder(env.AI);
}

/** Embeds texts, turning a model failure into a message the model can act on. */
async function embedOrExplain(model: Embedder, texts: string[]): Promise<number[][]> {
  try {
    return await model.embed(texts);
  } catch (error) {
    console.error(JSON.stringify({ event: "embedding_failed", embedder: model.name, error: (error as Error).name }));
    throw new ToolProblem("The search model could not be reached just now. Try again in a moment.");
  }
}

export const termsHitSchema = z.object({
  supplier: z.string(),
  document: z.string(),
  title: z.string(),
  line: z.number().int(),
  text: z.string(),
  similarity: z.number(),
});
export const termsSearchSchema = z.object({
  passages: z.array(termsHitSchema),
  abstained: z.boolean().describe("true when no passage was close enough: say the terms don't cover it. Never guess."),
  best_similarity: z.number().nullable(),
});
export type TermsSearch = z.infer<typeof termsSearchSchema>;

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The three passages nearest the question, from each document's newest version, optionally one supplier's only. */
export async function searchSupplierTerms(ctx: Pick<TenantContext, "orgId">, question: string, supplier?: string): Promise<TermsSearch> {
  const model = embedder();
  // Embedded before the transaction opens, so a slow model call holds no connection.
  const [vector] = await embedOrExplain(model, [question]);
  return forTenant(
    ctx,
    async (db) => {
      const supplierId = supplier ? (await findSupplier(db, ctx.orgId, supplier)).id : null;
      const { rows } = await db.query<{ supplier: string; document_id: string; title: string; line: number; content: string; similarity: number }>(
        `WITH latest AS (
           SELECT document_id, max(version) AS version FROM supplier_documents WHERE org_id = $1 GROUP BY document_id
         )
         SELECT s.name AS supplier, p.document_id, d.title, p.line, p.content, 1 - (p.embedding <=> $2::vector) AS similarity
           FROM supplier_passages p
           JOIN latest l ON l.document_id = p.document_id AND l.version = p.version
           JOIN supplier_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id AND d.version = p.version
           JOIN suppliers s ON s.org_id = d.org_id AND s.id = d.supplier_id
          WHERE p.org_id = $1 AND ($3::bigint IS NULL OR d.supplier_id = $3)
          ORDER BY p.embedding <=> $2::vector
          LIMIT 3`,
        [ctx.orgId, toVectorLiteral(vector), supplierId],
      );
      const hits = rows.map((r) => ({ supplier: r.supplier, document: r.document_id, title: r.title, line: r.line, text: r.content, similarity: round(Number(r.similarity)) }));
      const passages = hits.filter((h) => h.similarity >= model.threshold);
      return { passages, abstained: passages.length === 0, best_similarity: hits[0]?.similarity ?? null };
    },
    { readOnly: true },
  );
}

/** Checks a document before anything is embedded or stored. Throws ToolProblem. */
export function parseTerms(content: string): { line: number; content: string }[] {
  if (content.length > MAX_DOCUMENT_CHARS) throw new ToolProblem(`That document is ${content.length} characters; the limit is ${MAX_DOCUMENT_CHARS}. Split it into several documents.`);
  const { rules } = splitRules(content);
  if (!rules.length) throw new ToolProblem('No numbered rules found. Write the terms as numbered rules, one per line: "1. ...", "2. ...".');
  if (rules.length > MAX_RULES) throw new ToolProblem(`That document has ${rules.length} rules; the limit is ${MAX_RULES}. Split it into several documents.`);
  const lines = rules.map((r) => r.line);
  if (new Set(lines).size !== lines.length) throw new ToolProblem("Two rules have the same number. Number each rule once.");
  if (rules.some((r) => r.content.length > 2000)) throw new ToolProblem("One rule is longer than 2,000 characters. Split it into smaller rules.");
  return rules;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const addedDocumentSchema = z.object({ supplier: z.string(), document: z.string(), title: z.string(), version: z.number().int(), rules: z.number().int(), changed: z.boolean() });
export type AddedDocument = z.infer<typeof addedDocumentSchema>;

/**
 * Stores a NEW version of a supplier's document, one embedded passage per rule,
 * in one transaction: the document and all its passages appear together or not
 * at all. The same text again adds nothing. A document stays with the supplier
 * it was first saved for.
 */
export async function addSupplierDocument(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  input: { supplier: string; document_id: string; title: string; content: string },
): Promise<AddedDocument> {
  const rules = parseTerms(input.content);
  const vectors = await embedOrExplain(embedder(), rules.map((r) => r.content));
  const hash = await sha256(input.content);
  return forTenant(ctx, async (db) => {
    const supplier = await findSupplier(db, ctx.orgId, input.supplier);
    const { rows } = await db.query<{ version: number; content_hash: string; supplier_id: string }>(
      "SELECT version, content_hash, supplier_id FROM supplier_documents WHERE org_id = $1 AND document_id = $2 ORDER BY version DESC LIMIT 1",
      [ctx.orgId, input.document_id],
    );
    const current = rows[0];
    if (current && current.supplier_id !== supplier.id) {
      throw new ToolProblem(`The document id "${input.document_id}" belongs to another supplier. Choose a different id.`);
    }
    if (current && current.content_hash === hash) return { supplier: supplier.name, document: input.document_id, title: input.title, version: current.version, rules: rules.length, changed: false };
    const version = (current?.version ?? 0) + 1;
    await db.query("INSERT INTO supplier_documents (org_id, document_id, version, supplier_id, title, content_hash, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
      ctx.orgId,
      input.document_id,
      version,
      supplier.id,
      input.title,
      hash,
      ctx.userId,
    ]);
    for (let i = 0; i < rules.length; i++) {
      await db.query("INSERT INTO supplier_passages (org_id, document_id, version, line, content, embedding) VALUES ($1, $2, $3, $4, $5, $6::vector)", [
        ctx.orgId,
        input.document_id,
        version,
        rules[i].line,
        rules[i].content,
        toVectorLiteral(vectors[i]),
      ]);
    }
    return { supplier: supplier.name, document: input.document_id, title: input.title, version, rules: rules.length, changed: true };
  });
}
