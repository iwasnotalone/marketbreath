CREATE TABLE IF NOT EXISTS ai_settings (
 id integer PRIMARY KEY CHECK(id=1), config jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ai_settings(id,config) VALUES(1,'{"dailyCredits":100,"taskCredits":20,"globalDailyCny":100,"creditsPerCny":100,"maxCalls":7,"maxOutputTokens":2000,"maxInputBytes":64000,"timeoutSeconds":180,"backtestsPerDay":20,"rates":{}}') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS ai_accounts (
 owner_id uuid PRIMARY KEY REFERENCES app_users(id), daily_credits integer, bonus_credits integer NOT NULL DEFAULT 0 CHECK(bonus_credits>=0), disabled boolean NOT NULL DEFAULT false
);
ALTER TABLE ai_accounts ADD COLUMN IF NOT EXISTS request_exempt boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS ai_budgets (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES app_users(id), task_id uuid UNIQUE,
 kind text NOT NULL, provider text NOT NULL, model text NOT NULL,
 day date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Shanghai')::date),
 status text NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','settled','review')),
 daily_reserved integer NOT NULL, bonus_reserved integer NOT NULL, credits integer NOT NULL DEFAULT 0,
 reserved_micros bigint NOT NULL, cost_micros bigint NOT NULL DEFAULT 0, policy jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS ai_budgets_owner_day ON ai_budgets(owner_id,day);
CREATE TABLE IF NOT EXISTS ai_charges (
 id uuid PRIMARY KEY, budget_id uuid NOT NULL REFERENCES ai_budgets(id), kind text NOT NULL,
 status text NOT NULL CHECK(status IN ('started','completed','rejected','unknown')),
 estimated_micros bigint NOT NULL, cost_micros bigint, usage jsonb, input_tokens bigint, output_tokens bigint, cached_tokens bigint,
 created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE TABLE IF NOT EXISTS ai_admin_audit (
 id uuid PRIMARY KEY, admin_id uuid NOT NULL REFERENCES app_users(id), owner_id uuid, action text NOT NULL,
 detail jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);

-- Switch existing installations to simple abuse-prevention quotas once.
UPDATE ai_settings SET config=config || '{"mode":"requests","globalDailyTasks":500}'::jsonb WHERE NOT (config ? 'mode');

-- Keep custom limits and cost-mode budgets when introducing the script setting.
UPDATE ai_settings SET config=config || jsonb_build_object('maxLabScriptTokens',
 CASE WHEN config->>'mode'='requests' AND config->>'maxOutputTokens'='2000'
 THEN 8000 ELSE (config->>'maxOutputTokens')::integer END)
WHERE NOT (config ? 'maxLabScriptTokens');
