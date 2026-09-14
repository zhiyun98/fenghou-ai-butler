package com.fenghou.platform.miniapp;

import com.fenghou.platform.auth.AuthService;
import com.fenghou.platform.common.ApiException;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

@Service
public class MiniappService {
    private final JdbcTemplate jdbc;
    private final AuthService auth;
    private final RestClient http;
    private final String appId;
    private final String appSecret;

    public MiniappService(JdbcTemplate jdbc, AuthService auth, RestClient.Builder restClient,
            @Value("${fenghou.miniapp.app-id:}") String appId,
            @Value("${fenghou.miniapp.app-secret:}") String appSecret,
            @Value("${fenghou.miniapp.session-url:https://api.weixin.qq.com/sns/jscode2session}") String sessionUrl) {
        this.jdbc = jdbc;
        this.auth = auth;
        this.http = restClient.baseUrl(sessionUrl).build();
        this.appId = appId == null ? "" : appId.trim();
        this.appSecret = appSecret == null ? "" : appSecret.trim();
    }

    public AuthService.AuthResult login(String code) {
        if (appId.isBlank() || appSecret.isBlank()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "MINIAPP_NOT_CONFIGURED", "微信小程序登录尚未配置");
        }
        WechatSession session;
        try {
            session = http.get().uri(uri -> uri.queryParam("appid", appId)
                    .queryParam("secret", appSecret)
                    .queryParam("js_code", code.trim())
                    .queryParam("grant_type", "authorization_code")
                    .build()).retrieve().body(WechatSession.class);
        } catch (RuntimeException error) {
            throw new ApiException(HttpStatus.BAD_GATEWAY, "WECHAT_UNAVAILABLE", "微信登录服务暂时不可用");
        }
        if (session == null || session.openid() == null || session.openid().isBlank()) {
            String detail = session == null ? "微信返回为空" : session.errmsg();
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_WECHAT_CODE", detail == null || detail.isBlank() ? "微信登录凭证无效" : "微信登录凭证无效");
        }
        return auth.loginMiniapp(session.openid());
    }

    public DeviceBinding bindDevice(UUID userId, UUID tenantId, String clientDeviceId, String name) {
        String clientId = clientDeviceId.trim();
        var existing = jdbc.query("SELECT id,name,status,last_seen_at,created_at,priority FROM device WHERE owner_user_id=? AND client_device_id=? AND tenant_id=?",
                (rs, row) -> new DeviceBinding(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("status"),
                        rs.getObject("last_seen_at", java.time.OffsetDateTime.class), rs.getObject("created_at", java.time.OffsetDateTime.class), rs.getInt("priority")),
                userId, clientId, tenantId);
        if (!existing.isEmpty()) return existing.get(0);
        var now = java.time.OffsetDateTime.now(java.time.ZoneOffset.UTC);
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO device(id,tenant_id,owner_user_id,name,public_key,client_device_id,status,last_seen_at,created_at,updated_at,priority,capabilities_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                id, tenantId, userId, name.trim(), null, clientId, "ONLINE", now, now, now, 100, "[]");
        jdbc.update("INSERT INTO audit_event(id,tenant_id,actor_type,actor_id,device_id,action,resource_type,resource_id,result,occurred_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenantId, "USER", userId.toString(), id, "MINIAPP_DEVICE_BIND", "DEVICE", id.toString(), "SUCCESS", now);
        return new DeviceBinding(id, name.trim(), "ONLINE", now, now, 100);
    }

    public record DeviceBinding(UUID id, String name, String status, java.time.OffsetDateTime lastSeenAt,
            java.time.OffsetDateTime createdAt, int priority) {}
    private record WechatSession(String openid, String session_key, Integer errcode, String errmsg) {}
}
