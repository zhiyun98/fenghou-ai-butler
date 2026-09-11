CREATE TABLE action_approval (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenant(id),
    task_id UUID NOT NULL REFERENCES agent_task(id),
    device_id UUID NOT NULL REFERENCES device(id),
    requested_by UUID NOT NULL REFERENCES platform_user(id),
    action_type VARCHAR(120) NOT NULL,
    risk_level VARCHAR(16) NOT NULL,
    description VARCHAR(500) NOT NULL,
    arguments_json TEXT NOT NULL,
    status VARCHAR(16) NOT NULL,
    idempotency_key VARCHAR(80) NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    decided_by UUID REFERENCES platform_user(id),
    decision_note VARCHAR(500),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    decided_at TIMESTAMP WITH TIME ZONE,
    version BIGINT NOT NULL DEFAULT 0,
    UNIQUE (tenant_id, task_id, idempotency_key)
);

CREATE INDEX idx_approval_tenant_status_time ON action_approval(tenant_id, status, created_at DESC);
CREATE INDEX idx_approval_task ON action_approval(task_id, created_at);

