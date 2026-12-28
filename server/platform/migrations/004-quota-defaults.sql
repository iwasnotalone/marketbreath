-- Requests mode becomes the default: personal daily quota is 10, not the shipped 100.
-- Idempotent: only rewrites dailyCredits back to 10 when it is absent or still the shipped default.
UPDATE ai_settings SET config=config || '{"dailyCredits":10}'::jsonb WHERE config->>'dailyCredits' IS NULL OR (config->>'dailyCredits')::int = 100;
