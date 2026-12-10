-- 0005: supplier terms, searchable by meaning (src/supplier-terms.ts).
--
-- A supplier's terms (minimum orders, delivery, returns, payment, damages) are
-- stored as numbered rules, one passage per rule, each with a bge-m3 embedding
-- (1,024 numbers from Workers AI). search_supplier_terms cites "<supplier>,
-- <document> rule <line>", or abstains when nothing is close enough.
--
-- Same rules as before: org_id first in every key and foreign key, forced
-- row-level security, SELECT and INSERT only for the connector. Replacing a
-- document adds a new version; searches read only the newest one.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE supplier_documents (
  org_id       text NOT NULL,
  document_id  text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  version      integer NOT NULL CHECK (version > 0),
  supplier_id  bigint NOT NULL,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  content_hash text NOT NULL,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id, version),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, id)
);

CREATE TABLE supplier_passages (
  org_id      text NOT NULL,
  document_id text NOT NULL,
  version     integer NOT NULL,
  line        integer NOT NULL CHECK (line BETWEEN 1 AND 999),
  content     text NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, version, line),
  FOREIGN KEY (org_id, document_id, version) REFERENCES supplier_documents (org_id, document_id, version)
);

-- Cosine distance (<=>). At demo scale Postgres scans anyway; the index matters
-- at tens of thousands of passages.
CREATE INDEX supplier_passages_embedding_hnsw ON supplier_passages USING hnsw (embedding vector_cosine_ops);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier_documents', 'supplier_passages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I FOR ALL TO PUBLIC
                      USING (org_id = current_setting('app.tenant_id', true))
                      WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$, t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO app_connector', t);
    EXECUTE format('REVOKE TRUNCATE ON %I FROM PUBLIC, app_connector, CURRENT_USER', t);
  END LOOP;
END
$$;

-- The sample company "demo" gets a document, so the tenant tests have another
-- company's passage to hide. Its vector is a placeholder (all slots equal): it
-- only has to exist, never to match.
SELECT set_config('app.tenant_id', 'demo', true);
INSERT INTO supplier_documents (org_id, document_id, version, supplier_id, title, content_hash, created_by)
SELECT 'demo', 'demo-secret-terms', 1, id, 'Demo secret terms', 'migration-0005', 'migration 0005' FROM suppliers WHERE org_id = 'demo';
INSERT INTO supplier_passages (org_id, document_id, version, line, content, embedding)
VALUES ('demo', 'demo-secret-terms', 1, 1, 'Demo secret rule: never shown to another company.', array_fill(0.03125::real, ARRAY[1024])::vector);
