ALTER TABLE tenant_member ADD COLUMN role VARCHAR(32) NOT NULL DEFAULT 'MEMBER';

CREATE TABLE refresh_token (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES platform_user(id),
    tenant_id UUID NOT NULL REFERENCES tenant(id),
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    revoked_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE INDEX idx_refresh_token_user ON refresh_token(user_id, tenant_id);
