-- 0008: search by meaning. pgvector, the company's sales policies as passages
-- (one numbered rule each), and a plain-language description for each product.
--
-- Embeddings are bge-m3 vectors (1,024 numbers) from Workers AI. A migration
-- can't call the model, so the vectors start empty (NULL) and `npm run embed`
-- fills them; searches skip rows that have no vector yet.

CREATE EXTENSION IF NOT EXISTS vector;

-- One row per VERSION of a document. Replacing a document adds a new version and
-- searches read only the newest one, so the connector still needs no UPDATE or
-- DELETE right (test/roles.test.ts), and an old version can be shown if asked.
CREATE TABLE policy_documents (
  org_id       text NOT NULL,
  document_id  text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  version      integer NOT NULL CHECK (version > 0),
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  content_hash text NOT NULL,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id, version)
);

-- One row per rule ("line" is the rule's number in the document, so an answer
-- can cite "returns, rule 3"). The company is in the key and in the foreign key,
-- so a passage can only ever belong to a document of the same company.
CREATE TABLE policy_passages (
  org_id      text NOT NULL,
  document_id text NOT NULL,
  version     integer NOT NULL,
  line        integer NOT NULL CHECK (line > 0),
  content     text NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
  embedding   vector(1024),
  PRIMARY KEY (org_id, document_id, version, line),
  FOREIGN KEY (org_id, document_id, version) REFERENCES policy_documents (org_id, document_id, version)
);

-- Products get a description, and its embedding for find_products.
ALTER TABLE products ADD COLUMN description text CHECK (length(description) <= 500);
ALTER TABLE products ADD COLUMN description_embedding vector(1024);

-- HNSW indexes for cosine distance (<=>). At a few dozen rows per company Postgres
-- still scans, because a scan is cheaper; the index starts to matter at tens of
-- thousands of rows (see NOTES.md for the EXPLAIN output).
CREATE INDEX policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw ON products USING hnsw (description_embedding vector_cosine_ops);

-- The same guard as every other company table (migration 0006).
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_documents FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_passages FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector reads both and adds new versions (add_policy_document). It never
-- updates or deletes. Embeddings of the sample data are filled by the owner.
GRANT SELECT, INSERT ON policy_documents, policy_passages TO app_connector;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC, app_connector, CURRENT_USER;

-- The sample company's product descriptions: one plain sentence each.
SELECT set_config('app.tenant_id', 'demo', true);
UPDATE products SET description = d.description
FROM (VALUES
  ('Basmati Rice 5kg', 'Long-grain aged basmati rice for biryani, pulao and everyday family meals.'),
  ('Sella Rice 10kg', 'Parboiled golden sella rice in a bulk bag, firm grains that stay separate, for restaurants and caterers.'),
  ('Chakki Atta 10kg', 'Stone-ground whole wheat flour for making roti, chapati and paratha at home.'),
  ('Cooking Oil 5L', 'Refined vegetable cooking oil in a large can, for frying and everyday cooking.'),
  ('Desi Ghee 1kg', 'Pure clarified butter with a rich aroma, for sweets, parathas and festive cooking.'),
  ('Daal Chana 5kg', 'Split Bengal gram lentils, high in protein, for daal, halwa and snacks.'),
  ('Daal Masoor 5kg', 'Red split lentils that cook quickly into a soft, mild daal.'),
  ('Black Tea 950g', 'Strong loose black tea leaves for doodh patti and morning chai.'),
  ('Mango Juice 1L (12 pack)', 'Sweet mango fruit drink in one-litre cartons, a case of twelve for summer and parties.'),
  ('Garam Masala 200g', 'A warm blend of ground spices like cardamom, clove and cinnamon to finish curries.'),
  ('Red Chilli Powder 400g', 'Hot ground red chillies that add heat and colour to curries and marinades.'),
  ('Turmeric Powder 400g', 'Ground turmeric root that gives food a yellow colour and earthy flavour.')
) AS d(name, description)
WHERE products.org_id = 'demo' AND products.name = d.name;

-- One policy document for the sample company, so the data matrix has another
-- company's rows to hide in both new tables. Its vectors come from npm run embed.
INSERT INTO policy_documents (org_id, document_id, version, title, content_hash, created_by)
VALUES ('demo', 'returns', 1, 'Returns policy', 'migration-0008', 'migration 0008');
INSERT INTO policy_passages (org_id, document_id, version, line, content) VALUES
  ('demo', 'returns', 1, 1, 'Unopened goods can be returned within 14 days of delivery for a full credit note.'),
  ('demo', 'returns', 1, 2, 'Opened food items cannot be returned unless they were damaged or past their date on delivery.');
