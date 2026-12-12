# Step 08 notes: Search by meaning with pgvector on Neon

**Live MCP URL:** https://learn-mcp-step-08.osama-minhas333.workers.dev/mcp

<!-- screenshots -->
| Claude | ChatGPT |
| --- | --- |
| <img src="screenshots/claude.png" alt="This step's server in Claude" width="420"> | <img src="screenshots/chatgpt.png" alt="This step's server in ChatGPT" width="420"> |

What each screenshot proves is under Results below.
All of this step's screenshots are in [screenshots/](screenshots/). `claude.png` and `chatgpt.png`
are also in the step folder itself, where the submission checklist asks for them.

## What I built

The step 7 multi-tenant sales server, now able to search by meaning. Everything stays in the same Neon tables, under the same forced row-level security, on both tiers.

- **Migration 0008** turns on pgvector and adds two tables:
  - `policy_documents`: one row per version of a document.
  - `policy_passages`: one row per numbered rule, with `embedding vector(1024)`.

  It also adds `products.description` and `products.description_embedding`, plus HNSW cosine indexes. Both new tables are under forced RLS, and the company is in every key and foreign key. The connector role may read and add rows (`SELECT`, `INSERT`) but never update or delete them. Replacing a document adds a new version, so the step 6 rule "no UPDATE right" still holds.
- **Embeddings.** `src/embed.ts` calls `@cf/baai/bge-m3` on Workers AI through the `AI` binding and rejects any answer that isn't 1,024 numbers per text. It also has a deterministic offline test embedder (hashed words, `EMBEDDER=test`), used by the tests and CI, with `remoteBindings: false` in the test config.
- **Tools.**
  - `search_sales_policy` (read-only) returns up to three rules from the newest version of each document, each with its document, rule number and similarity. Below the threshold it returns `abstained: true` and tells the model to say the policies don't cover the question.
  - `find_products` (read-only) searches product descriptions by meaning ("something to make roti with").
  - `add_policy_document` (admin only, destructive, idempotent) adds a new version with one passage per numbered rule. It embeds the rules *before* the transaction opens, so a slow model call never holds a database connection. It enforces limits: 20,000 characters, 50 rules, unique numbers.
- **Policies.** Two sets, three documents each (discounts, returns, credit terms):
  - `policies/standard`: staff may discount up to 10%, or up to 15% with approval.
  - `policies/enterprise`: up to 5%, up to 8% with approval, never above 8%.
- **Scripts.**
  - `npm run embed [-- --production]` loads the standard set for `demo` and every shared company, and the enterprise set for the dedicated database's `demo` and every dedicated company. It fills every missing vector. It runs as the owner, one transaction per company. It is safe to run twice: the second run adds nothing.
  - `npm run eval:retrieval [-- --test] [--sweep] [--update-baseline]` runs the question set.
  - `npm run db:explain-search` shows the query plan.
- **CI:** `.github/workflows/step-08.yml` runs the typecheck, the full suite against a `pgvector/pgvector:pg16` service, and the question set with the test embedder. It fails if any number drops below `evals/baseline.json`.
- **Tests:** 132 passing (116 before).
  - The new `test/search.test.ts` checks the splitter and its limits, the test embedder, the vector checks, cited answers, abstention, versioning, the member 403, bad documents, `find_products` and search on the dedicated tier.
  - The data matrix has rows for the three new tools. The sample company's passages and products get real vectors there, so a search that lost its company *would* find them, and no reply may contain any of their text.

## Retrieval results (evals/retrieval.json)

Twelve policy questions, six per company: five answerable ones in a user's own words (not the policy's words) and one off-topic question. There are also five product questions, including one for something we don't sell. Each question is asked only against its own company's policies.

| Embedder | Found in top three | First result right | Correct abstentions | Wrong abstentions | Products |
| --- | --- | --- | --- | --- | --- |
| bge-m3 (Workers AI), threshold **0.57** | **10/10** | 8/10 | **2/2** | 0 | 5/5 |
| test embedder (word matching), threshold 0.2 | 1/10 | 0/10 | 1/2 | 9 | 3/5 |

**How I chose the threshold** (`npm run eval:retrieval -- --sweep`):

- Every answerable question scored 0.60 or more for its expected rule. The lowest was "flour that tasted bad after opening", at 0.601.
- Every off-topic question scored 0.53 or less. The highest was the head-office wifi question, at 0.522.
- So any threshold from 0.55 to 0.60 gives 10/10 and 2/2. 0.65 already loses 4 answers, and 0.50 answers one off-topic question.
- I picked 0.57, a little nearer the off-topic side, because a wrong abstention ("ask a manager") costs less than a wrong citation.
- The margin is small (0.52 against 0.60), so the threshold must be re-checked whenever the policies or the model change. That is exactly what the question set is for.

**Search by words against search by meaning.** The test embedder is a pure word matcher, so its row above *is* search by words. It finds 1 of 10 paraphrased questions. It only does well where the query shares words with the text, such as the exact product name "Basmati Rice 5kg" (0.39, first). bge-m3 also ranks that exact name first (0.65). So on this question set, hybrid search would add nothing, and I did not add it. It would earn its place with product codes (SKUs such as `RIC-5`), which these products don't have yet.

CI runs the test embedder, because CI has no Cloudflare login. Its baseline guards the plumbing (splitting, scoping, scoring), and a drop fails the build. The bge-m3 numbers are measured on my machine through `wrangler login` and kept in `evals/baseline.json` as well.

## Index and EXPLAIN (npm run db:explain-search -- --production)

There are 17 passages for the sample company. **As planned**, Postgres reads the company's rows through the primary key (`org_id = 'demo'`, one page) and does a top-3 heapsort. That is exact and the cheapest plan at this size. **With scans and sorts discouraged**, it uses `Index Scan using policy_passages_embedding_hnsw`, ordered by `<=>` and filtered on `org_id`, so the index works.

The index starts to matter at tens of thousands of passages. At that size there is one caveat for multi-tenancy: HNSW finds the nearest neighbours *across all companies*, and the row-level security filter runs afterwards. A small company in a big table could get fewer than three results. pgvector 0.8's iterative scans (`SET hnsw.iterative_scan = relaxed_order`) fix this. So does a partial index per large company. Exactness is never at risk, because the filter still runs on every row returned.

## Cost estimate

- **Storage:** `vector(1024)` is 4 bytes × 1,024 + 8, about 4.1 KB per passage. That is about 4 MB per 1,000 passages, plus roughly the same again for the HNSW index, so about 8 to 10 MB per 1,000. That is well inside Neon's free 0.5 GB.
- **Embedding:** a rule is about 30 tokens, so 1,000 passages are about 30,000 tokens. At 1,075 neurons per million tokens, that is about 32 neurons, or $0.0004 at $0.011 per 1,000 neurons, and it fits easily in the free 10,000 neurons per day (Cloudflare Workers AI pricing page, checked 2026-12-08). Each search embeds one question, about 15 tokens, so roughly 600,000 searches a day fit in the free allowance.

## Resources

| Resource | Name |
| --- | --- |
| Worker | `learn-mcp-step-08` (with the `AI` binding) |
| D1 (sign-in) | `learn-mcp-step-08-auth` |
| KV | `learn-mcp-step-08-tenant-kv` |
| Neon, shared | project `learn-mcp`, branches `step-08` (production) and `step-08-dev` |
| Neon, dedicated | project `stockroom-enterprise`, branches `step-08` (production) and `step-08-dev` |
| Hyperdrive | `learn-mcp-step-08` (shared), `learn-mcp-step-08-enterprise` (dedicated), both with caching off |

## Trying it in Claude and ChatGPT

After signing up, run `npm run db:seed -- <email>` and `npm run embed -- --production` so your company has sales data, policies and product vectors.

1. **A cited answer:** "A shopkeeper wants 12% off. Can I agree to that myself?" The answer should be *discounts rule 2*: up to 15% with the sales manager's approval.
2. **An abstention:** "Which cricket team sponsors our delivery vans?" It should say the policies don't cover this.
3. **Products by meaning:** "Do we sell something for making roti?" The answer should be Chakki Atta 10kg.
4. **Same question, two companies:** ask "Can I give 7% off without asking anyone?" as a shared-tier user (yes, the limit is 10%) and as the dedicated-tier user (no, 5% without approval, 8% with it).
5. **Admin only:** "Add a delivery policy: 1. We deliver Monday to Saturday. 2. Orders before noon ship the same day." It is saved for an admin and refused (403) for a member. Then ask "Do you deliver on Sundays?"

## Results (2026-12-08)

Both companies were seeded on production first: `db:seed` for user 1 (shared tier), `db:make-dedicated` for user 2 (dedicated tier, 141 sample orders), then `embed -- --production` (3 policy documents and 12 product vectors per company).

- **Claude, user 1** (`osama.minhas333`, "Osama Minhas's company", shared tier, standard policies), `claude.png`:
  - "A shopkeeper wants 12% off. Can I agree to that myself?" `search_sales_policy` was called. The answer: no, up to 10% alone (discounts rule 1), and above 10% up to 15% needs the sales manager's approval (discounts rule 2). Cited, as expected.
  - "Which cricket team sponsors our delivery vans?" `search_sales_policy` was called and abstained. Claude said no policy covers it and pointed to a manager. As expected.
- **ChatGPT, user 2** (`armanbusinesses9`, "Arman Businesses's company", dedicated tier, enterprise policies), `chatgpt.png`:
  - "Can I give 7% off without asking anyone?" The answer: no, citing the enterprise discount policy rule 1 (up to 5% without asking anyone). For user 1 the same question falls under the standard 10% limit (discounts rule 1 above), so the same question gets a different answer per company. This shows that each company searches only its own policies.


## Defence video

- **Defence video** (up to five minutes): [https://youtu.be/vm9cmXtWP2A](https://youtu.be/vm9cmXtWP2A) (unlisted)

## How to run it

From this folder, with Node 24 and Docker. The secrets are set once per Worker with `npx wrangler secret put <NAME>`, typed at the prompt, never in a file that is committed.

```bash
npm install                                     # the pinned dependencies
npm run test:db                                 # the local test Postgres in Docker, port 54329
npm run typecheck                               # wrangler types && tsc
npm test                                        # 136 tests in the Workers runtime, including the cross-tenant suite
npm run eval:retrieval -- --test                # the retrieval question set, offline (CI); without --test it uses bge-m3

cp .dev.vars.example .dev.vars                  # then put a random BETTER_AUTH_SECRET in it
cp .env.example .env                            # Neon owner connection strings: scripts only, never the Worker
npx wrangler d1 migrations apply learn-mcp-step-08-auth --local  # the sign-in tables for npm run dev
npm run dev                                     # http://localhost:8794/mcp

npm run db:migrate:all -- --production          # Neon migrations on every tenant database, as the owner role
npm run db:make-dedicated -- <admin-email> "<company>" --production  # move one company to its own database (enterprise tier)
npm run db:seed -- <your-sign-in-email> --production  # demo data into your company, after you sign up
npm run embed -- --production                   # policies and their bge-m3 embeddings
npm run deploy                                  # learn-mcp-step-08 on Cloudflare
```

## Audit remediation (2026-12-10)

An independent review of steps 1 to 19 found bugs that the earlier tests didn't cover. Each fix below has a regression test that failed before the fix and passes after it. The Results above are unchanged: they record what the screenshots showed on the day they were taken.

- **Customer questions group by customer ID (F2).** `answer_business_question` (`best_customers`, `orders_per_customer`, `inactive_customers`) and `get_sales_summary` by customer grouped customers by name, but only emails are unique, so two customers called Asim were merged. Tests: `sales.test.ts`.

After the fixes: typecheck passes, and **136 tests pass**. Redeployed on 2026-12-10 with these fixes; the live `/mcp` answers 401 without a token and serves its protected-resource metadata.

## Practice

1 A, 2 D, 3 B, 4 C, 5 B, 6 A, 7 D, 8 B, 9 C, 10 D

## Reflection

What I learned: I learned that useful semantic search must return the right company's policy, cite the rule and admit when it has no good match.
What was hard and how I got past it: Choosing a similarity cutoff needed more than guessing. Comparing answerable and off-topic questions across thresholds led to 0.57 for my recorded question set, with the understanding that new policies could change that choice.
What I will learn next on my own: I want to add harder paraphrases and near-miss questions to see where retrieval or abstention breaks.