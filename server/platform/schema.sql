CREATE TABLE IF NOT EXISTS app_users (
 id uuid PRIMARY KEY, phone text UNIQUE NOT NULL, nickname text NOT NULL,
 role text NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')), created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS password_hash TEXT;
CREATE TABLE IF NOT EXISTS app_sessions (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES app_users(id), expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS app_sessions_user ON app_sessions(user_id);
CREATE TABLE IF NOT EXISTS app_usage (
 id bigserial PRIMARY KEY, user_id uuid REFERENCES app_users(id), action text NOT NULL,
 status integer NOT NULL, duration_ms integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS knowledge_bases (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES app_users(id), title text NOT NULL,
 active_version uuid, latest_version uuid, enabled boolean NOT NULL DEFAULT true, deleted_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS knowledge_versions (
 id uuid PRIMARY KEY, base_id uuid NOT NULL REFERENCES knowledge_bases(id), number integer NOT NULL,
 content text NOT NULL, constraints jsonb NOT NULL DEFAULT '{}', file_ref text,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','indexing','ready','failed','cancelled')),
 retrieval_method text NOT NULL DEFAULT 'keyword', tokenizer_version text NOT NULL DEFAULT 'intl-zh-word-v1',
 chunk_version text NOT NULL, error text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(base_id,number)
);
CREATE TABLE IF NOT EXISTS knowledge_chunks (
 id uuid PRIMARY KEY, version_id uuid NOT NULL REFERENCES knowledge_versions(id), ordinal integer NOT NULL,
 content text NOT NULL, search tsvector NOT NULL, UNIQUE(version_id,ordinal)
);
CREATE INDEX IF NOT EXISTS chunks_version ON knowledge_chunks(version_id);
CREATE INDEX IF NOT EXISTS chunks_search ON knowledge_chunks USING gin(search);
CREATE TABLE IF NOT EXISTS app_conversations (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES app_users(id), title text NOT NULL,
 context jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_tasks (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES app_users(id), kind text NOT NULL CHECK(kind IN ('index','analysis','backtest')),
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','cancel_requested','completed','failed','cancelled','needs_review')),
 input jsonb NOT NULL, result jsonb, error text, trace_id text NOT NULL,
 idempotency_key text NOT NULL, attempt_id uuid, attempt_count integer NOT NULL DEFAULT 0,
 lease_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS tasks_owner ON agent_tasks(owner_id,created_at DESC);
CREATE TABLE IF NOT EXISTS user_feedback (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES app_users(id),
 content text NOT NULL CHECK(length(content) BETWEEN 1 AND 2000),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS feedback_created ON user_feedback(created_at DESC,id);
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE INDEX IF NOT EXISTS tasks_conversation ON agent_tasks((input->>'conversationId'));
CREATE UNIQUE INDEX IF NOT EXISTS one_active_conversation_task ON agent_tasks((input->>'conversationId'))
 WHERE kind='analysis' AND status IN ('queued','running','cancel_requested');
CREATE TABLE IF NOT EXISTS task_attempts (
 id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES agent_tasks(id), number integer NOT NULL,
 status text NOT NULL, error text, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, UNIQUE(task_id,number)
);
CREATE TABLE IF NOT EXISTS task_outbox (
 id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES agent_tasks(id), available_at timestamptz NOT NULL DEFAULT now(),
 sent_at timestamptz, publish_attempts integer NOT NULL DEFAULT 0, last_error text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outbox_pending ON task_outbox(available_at) WHERE sent_at IS NULL;
CREATE TABLE IF NOT EXISTS model_calls (
 id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES agent_tasks(id), attempt_id uuid NOT NULL REFERENCES task_attempts(id),
 kind text NOT NULL, model text NOT NULL, status text NOT NULL, usage jsonb, error text,
 started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE TABLE IF NOT EXISTS retrieval_runs (
 id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES agent_tasks(id), attempt_id uuid NOT NULL REFERENCES task_attempts(id),
 version_id uuid NOT NULL REFERENCES knowledge_versions(id), detail jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS recall_settings (
 owner_id uuid PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS recall_items (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
 slot text NOT NULL, kind text NOT NULL CHECK(kind IN ('preference','episode')),
 body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 160),
 updated_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 UNIQUE(owner_id,slot)
);
CREATE INDEX IF NOT EXISTS recall_owner_time ON recall_items(owner_id,updated_at DESC);
CREATE TABLE IF NOT EXISTS answer_ratings (
 task_id uuid PRIMARY KEY REFERENCES agent_tasks(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
 useful boolean NOT NULL, tools_ok boolean, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS research_memory (
 owner_id uuid PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
 body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 500), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS research_graph_state (
 task_id uuid PRIMARY KEY REFERENCES agent_tasks(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES app_users(id), attempt_id uuid NOT NULL REFERENCES task_attempts(id),
 fingerprint text NOT NULL, state jsonb NOT NULL, pending boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION clear_research_graph_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM research_graph_state WHERE task_id=NEW.id;
 RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER clear_research_graph AFTER UPDATE OF status ON agent_tasks
 FOR EACH ROW WHEN (NEW.kind='analysis' AND NEW.status IN ('completed','failed','cancelled','needs_review'))
 EXECUTE FUNCTION clear_research_graph_state();
DELETE FROM research_graph_state s USING agent_tasks t WHERE s.task_id=t.id AND t.status IN ('completed','failed','cancelled','needs_review');
CREATE TABLE IF NOT EXISTS tool_runs (
 task_id uuid NOT NULL REFERENCES agent_tasks(id), attempt_id uuid NOT NULL REFERENCES task_attempts(id),
 call_id text NOT NULL, detail jsonb NOT NULL, started_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(task_id,attempt_id,call_id)
);
