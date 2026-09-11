package com.fenghou.platform.audit;

import com.fenghou.platform.common.ApiException;
import com.fenghou.platform.common.ApiResponse;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/audit-events")
public class AuditController {
    private final JdbcTemplate jdbc;
    public AuditController(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    @GetMapping
    ApiResponse<List<AuditView>> list(@AuthenticationPrincipal Jwt jwt,
            @RequestParam(defaultValue = "50") int limit,
            @RequestParam(defaultValue = "0") int offset) {
        if (!"OWNER".equals(jwt.getClaimAsString("role"))) {
            throw new ApiException(HttpStatus.FORBIDDEN, "INSUFFICIENT_ROLE", "仅空间所有者可查看审计日志");
        }
        int safeLimit = Math.max(1, Math.min(limit, 100));
        int safeOffset = Math.max(0, offset);
        UUID tenant = UUID.fromString(jwt.getClaimAsString("tenant_id"));
        return ApiResponse.ok(jdbc.query("SELECT id,actor_type,actor_id,device_id,action,resource_type,resource_id,result,trace_id,sanitized_details,occurred_at FROM audit_event WHERE tenant_id=? ORDER BY occurred_at DESC LIMIT ? OFFSET ?",
                (rs, row) -> new AuditView(rs.getObject("id", UUID.class), rs.getString("actor_type"),
                        rs.getString("actor_id"), rs.getObject("device_id", UUID.class), rs.getString("action"),
                        rs.getString("resource_type"), rs.getString("resource_id"), rs.getString("result"),
                        rs.getString("trace_id"), rs.getString("sanitized_details"),
                        rs.getObject("occurred_at", OffsetDateTime.class)), tenant, safeLimit, safeOffset));
    }

    public record AuditView(UUID id, String actorType, String actorId, UUID deviceId, String action,
            String resourceType, String resourceId, String result, String traceId, String details,
            OffsetDateTime occurredAt) {}
}
