ALTER TABLE action_approval ADD COLUMN argument_hash VARCHAR(64);
ALTER TABLE action_approval ADD COLUMN consumed_at TIMESTAMP WITH TIME ZONE;

UPDATE action_approval
SET argument_hash = 'legacy-' || REPLACE(CAST(id AS VARCHAR), '-', '')
WHERE argument_hash IS NULL;

ALTER TABLE action_approval ALTER COLUMN argument_hash SET NOT NULL;

