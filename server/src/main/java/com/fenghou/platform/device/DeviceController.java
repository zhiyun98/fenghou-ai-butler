package com.fenghou.platform.device;

import com.fenghou.platform.common.ApiResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/devices")
public class DeviceController {
    private final JdbcTemplate jdbc;
    public DeviceController(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    @GetMapping
    ApiResponse<List<DeviceView>> list(@AuthenticationPrincipal Jwt jwt) {
        UUID tenant = UUID.fromString(jwt.getClaimAsString("tenant_id"));
        return ApiResponse.ok(jdbc.query("SELECT id,name,status,last_seen_at,created_at FROM device WHERE tenant_id=? ORDER BY created_at DESC",
                (rs, row) -> new DeviceView(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("status"),
                        rs.getObject("last_seen_at", OffsetDateTime.class), rs.getObject("created_at", OffsetDateTime.class)), tenant));
    }

    @PostMapping
    @Transactional
    ApiResponse<DeviceView> register(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody RegisterDevice request) {
        UUID tenant = UUID.fromString(jwt.getClaimAsString("tenant_id"));
        UUID user = UUID.fromString(jwt.getSubject());
        UUID id = UUID.randomUUID();
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        jdbc.update("INSERT INTO device(id,tenant_id,owner_user_id,name,public_key,status,last_seen_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                id, tenant, user, request.name().trim(), request.publicKey(), "ONLINE", now, now, now);
        jdbc.update("INSERT INTO audit_event(id,tenant_id,actor_type,actor_id,device_id,action,resource_type,resource_id,result,occurred_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenant, "USER", user.toString(), id, "DEVICE_REGISTER", "DEVICE", id.toString(), "SUCCESS", now);
        return ApiResponse.ok(new DeviceView(id, request.name().trim(), "ONLINE", now, now));
    }

    public record RegisterDevice(@NotBlank @Size(max = 120) String name, @Size(max = 8000) String publicKey) {}
    public record DeviceView(UUID id, String name, String status, OffsetDateTime lastSeenAt, OffsetDateTime createdAt) {}
}
