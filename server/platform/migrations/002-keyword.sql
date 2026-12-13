-- Preserve historical embedding metadata and vectors on existing installations.
-- New databases do not create a vector extension or vector columns.
ALTER TABLE knowledge_versions ADD COLUMN IF NOT EXISTS retrieval_method text NOT NULL DEFAULT 'keyword';
ALTER TABLE knowledge_versions ADD COLUMN IF NOT EXISTS tokenizer_version text NOT NULL DEFAULT 'intl-zh-word-v1';
DO $$
DECLARE legacy_column text;
BEGIN
  FOREACH legacy_column IN ARRAY ARRAY['embedding_model','embedding_revision','dimensions'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema=current_schema() AND c.table_name='knowledge_versions' AND c.column_name=legacy_column) THEN
      EXECUTE format('ALTER TABLE knowledge_versions ALTER COLUMN %I DROP NOT NULL',legacy_column);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='knowledge_chunks' AND column_name='embedding') THEN
    ALTER TABLE knowledge_chunks ALTER COLUMN embedding DROP NOT NULL;
  END IF;
END $$;
