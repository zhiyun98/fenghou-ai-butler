CREATE TABLE agent_task (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenant(id),
    agent_id UUID NOT NULL REFERENCES agent_asset(id),
    agent_version INTEGER NOT NULL,
    requested_by UUID NOT NULL REFERENCES platform_user(id),
    assigned_device_id UUID REFERENCES device(id),
    status VARCHAR(32) NOT NULL,
    input_json TEXT NOT NULL,
    result_json TEXT,
    error_code VARCHAR(80),
    idempotency_key VARCHAR(80) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    started_at TIMESTAMP WITH TIME ZONE,
    completed_at TIMESTAMP WITH TIME ZONE,
    version BIGINT NOT NULL DEFAULT 0,
    UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX idx_task_tenant_status_time ON agent_task(tenant_id, status, created_at DESC);
CREATE INDEX idx_task_device_status ON agent_task(assigned_device_id, status);
