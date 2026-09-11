CREATE TABLE task_execution_event (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenant(id),
    task_id UUID NOT NULL REFERENCES agent_task(id),
    device_id UUID NOT NULL REFERENCES device(id),
    event_type VARCHAR(40) NOT NULL,
    summary VARCHAR(300) NOT NULL,
    details_json TEXT,
    occurred_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE INDEX idx_task_event_task_time ON task_execution_event(task_id, occurred_at);
CREATE INDEX idx_task_event_tenant_time ON task_execution_event(tenant_id, occurred_at DESC);
