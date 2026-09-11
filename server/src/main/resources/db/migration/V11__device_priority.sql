ALTER TABLE device ADD COLUMN priority INTEGER NOT NULL DEFAULT 100;
ALTER TABLE device ADD CONSTRAINT ck_device_priority CHECK (priority BETWEEN 1 AND 1000);
CREATE INDEX idx_device_tenant_priority ON device(tenant_id, priority DESC, last_seen_at);
