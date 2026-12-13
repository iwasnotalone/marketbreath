ALTER TABLE knowledge_bases ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE knowledge_bases ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
