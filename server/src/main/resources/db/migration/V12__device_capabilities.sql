ALTER TABLE device ADD COLUMN capabilities_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agent_task ADD COLUMN required_capabilities_json TEXT NOT NULL DEFAULT '[]';
