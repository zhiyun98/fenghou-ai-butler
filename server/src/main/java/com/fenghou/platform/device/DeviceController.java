package com.fenghou.platform.device;

import com.fenghou.platform.common.ApiResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/devices")
public class DeviceController {
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    public DeviceController(JdbcTemplate jdbc, ObjectMapper json) { this.jdbc = jdbc; this.json = json; }

    @GetMapping
    ApiResponse<List<DeviceView>> list(@AuthenticationPrincipal Jwt jwt) {
        UUID tenant = UUID.fromString(jwt.getClaimAsString("tenant_id"));
        return ApiResponse.ok(jdbc.query("SELECT id,name,status,last_seen_at,created_at,priority FROM device WHERE tenant_id=? ORDER BY priority DESC,created_at DESC",
                (rs, row) -> deviceView(rs), tenant));
    }

    @PostMapping
    @Transactional
    ApiResponse<DeviceView> register(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody RegisterDevice request) {
        UUID tenant = UUID.fromString(jwt.getClaimAsString("tenant_id"));
        UUID user = UUID.fromString(jwt.getSubject());
        UUID id = UUID.randomUUID();
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        jdbc.update("INSERT INTO device(id,tenant_id,owner_user_id,name,public_key,status,last_seen_at,created_at,updated_at,priority,capabilities_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                id, tenant, user, request.name().trim(), request.publicKey(), "ONLINE", now, now, now, request.priority(), encode(request.capabilities()));
        jdbc.update("INSERT INTO audit_event(id,tenant_id,actor_type,actor_id,device_id,action,resource_type,resource_id,result,occurred_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenant, "USER", user.toString(), id, "DEVICE_REGISTER", "DEVICE", id.toString(), "SUCCESS", now);
        return ApiResponse.ok(new DeviceView(id, request.name().trim(), "ONLINE", now, now, request.priority()));
    }

    @PostMapping("/{deviceId}/heartbeat")
    ApiResponse<DeviceView> heartbeat(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID deviceId) {
        UUID tenant = UUID.fromString(jwt.getClaimAsString("tenant_id"));
        UUID user = UUID.fromString(jwt.getSubject());
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        int updated = jdbc.update("UPDATE device SET status='ONLINE',last_seen_at=?,updated_at=? WHERE id=? AND tenant_id=? AND owner_user_id=? AND status<>'REVOKED'",
                now, now, deviceId, tenant, user);
        if (updated == 0) throw new com.fenghou.platform.common.ApiException(
                org.springframework.http.HttpStatus.NOT_FOUND, "DEVICE_NOT_FOUND", "设备不存在");
        return ApiResponse.ok(jdbc.queryForObject("SELECT id,name,status,last_seen_at,created_at,priority FROM device WHERE id=? AND tenant_id=?",
                (rs, row) -> deviceView(rs), deviceId, tenant));
    }

    @DeleteMapping("/{deviceId}")
    @Transactional
    ApiResponse<java.util.Map<String, Boolean>> revoke(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID deviceId) {
        UUID tenant = UUID.fromString(jwt.getClaimAsString("tenant_id"));
        UUID user = UUID.fromString(jwt.getSubject());
        boolean owner = "OWNER".equals(jwt.getClaimAsString("role"));
        int updated = owner
                ? jdbc.update("UPDATE device SET status='REVOKED',updated_at=?,version=version+1 WHERE id=? AND tenant_id=? AND status<>'REVOKED'",
                        OffsetDateTime.now(ZoneOffset.UTC), deviceId, tenant)
                : jdbc.update("UPDATE device SET status='REVOKED',updated_at=?,version=version+1 WHERE id=? AND tenant_id=? AND owner_user_id=? AND status<>'REVOKED'",
                        OffsetDateTime.now(ZoneOffset.UTC), deviceId, tenant, user);
        if (updated == 0) throw new com.fenghou.platform.common.ApiException(
                org.springframework.http.HttpStatus.NOT_FOUND, "DEVICE_NOT_FOUND", "设备不存在或无权注销");
        jdbc.update("INSERT INTO audit_event(id,tenant_id,actor_type,actor_id,device_id,action,resource_type,resource_id,result,occurred_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenant, "USER", user.toString(), deviceId, "DEVICE_REVOKE", "DEVICE", deviceId.toString(), "SUCCESS", OffsetDateTime.now(ZoneOffset.UTC));
        return ApiResponse.ok(java.util.Map.of("revoked", true));
    }

    private DeviceView deviceView(java.sql.ResultSet rs) throws java.sql.SQLException {
        OffsetDateTime lastSeen = rs.getObject("last_seen_at", OffsetDateTime.class);
        String storedStatus = rs.getString("status");
        String status = "REVOKED".equals(storedStatus) ? "REVOKED"
                : lastSeen != null && lastSeen.toInstant().isAfter(Instant.now().minusSeconds(120)) ? "ONLINE" : "OFFLINE";
        return new DeviceView(rs.getObject("id", UUID.class), rs.getString("name"), status,
                lastSeen, rs.getObject("created_at", OffsetDateTime.class), rs.getInt("priority"));
    }

    private String encode(List<String> values) { try { return json.writeValueAsString(values == null ? List.of() : values.stream().map(String::trim).filter(v -> v.matches("[A-Za-z0-9_.-]{1,40}")).distinct().limit(50).toList()); } catch (JsonProcessingException e) { throw new IllegalArgumentException(e); } }
    public record RegisterDevice(@NotBlank @Size(max = 120) String name, @Size(max = 8000) String publicKey,
            @jakarta.validation.constraints.Min(1) @jakarta.validation.constraints.Max(1000) Integer priority, List<String> capabilities) {
        public RegisterDevice { if (priority == null) priority = 100; }
    }
    public record DeviceView(UUID id, String name, String status, OffsetDateTime lastSeenAt, OffsetDateTime createdAt, int priority) {}
}
