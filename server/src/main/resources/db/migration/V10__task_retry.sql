ALTER TABLE agent_task ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_task ADD COLUMN max_retries INTEGER NOT NULL DEFAULT 3;
ALTER TABLE agent_task ADD COLUMN next_attempt_at TIMESTAMP WITH TIME ZONE;
CREATE INDEX idx_task_retry_queue ON agent_task(status, next_attempt_at, created_at);
