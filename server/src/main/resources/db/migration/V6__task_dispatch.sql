ALTER TABLE agent_task ADD COLUMN lease_token_hash VARCHAR(64);
ALTER TABLE agent_task ADD COLUMN lease_expires_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE agent_task ADD COLUMN updated_at TIMESTAMP WITH TIME ZONE;

UPDATE agent_task SET updated_at = created_at WHERE updated_at IS NULL;
ALTER TABLE agent_task ALTER COLUMN updated_at SET NOT NULL;

CREATE INDEX idx_task_dispatch_queue
    ON agent_task(tenant_id, status, assigned_device_id, created_at);

