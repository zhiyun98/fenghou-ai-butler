ALTER TABLE platform_user ADD COLUMN wechat_open_id VARCHAR(128);
CREATE UNIQUE INDEX idx_platform_user_wechat_open_id ON platform_user(wechat_open_id);

ALTER TABLE device ADD COLUMN client_device_id VARCHAR(128);
CREATE UNIQUE INDEX idx_device_owner_client_id ON device(owner_user_id, client_device_id);
