CREATE TABLE agent_asset (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenant(id),
    owner_user_id UUID NOT NULL REFERENCES platform_user(id),
    name VARCHAR(120) NOT NULL,
    description VARCHAR(500) NOT NULL,
    status VARCHAR(32) NOT NULL,
    current_version INTEGER,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    version BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE agent_version (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenant(id),
    agent_id UUID NOT NULL REFERENCES agent_asset(id),
    version_no INTEGER NOT NULL,
    system_prompt TEXT NOT NULL,
    model_config_json TEXT NOT NULL,
    tool_grants_json TEXT NOT NULL,
    knowledge_bindings_json TEXT NOT NULL,
    created_by UUID NOT NULL REFERENCES platform_user(id),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    UNIQUE (agent_id, version_no)
);

CREATE INDEX idx_agent_tenant_status ON agent_asset(tenant_id, status);
CREATE INDEX idx_agent_version_agent ON agent_version(agent_id, version_no DESC);
