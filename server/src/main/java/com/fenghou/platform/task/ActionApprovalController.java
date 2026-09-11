package com.fenghou.platform.task;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fenghou.platform.common.ApiException;
import com.fenghou.platform.common.ApiResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
public class ActionApprovalController {
    private static final int APPROVAL_MINUTES = 15;
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    public ActionApprovalController(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    @PostMapping("/tasks/{taskId}/approvals")
    @Transactional
    ApiResponse<ApprovalView> request(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId,
            @RequestHeader("Idempotency-Key") @NotBlank @Size(max=80) String idempotencyKey,
            @Valid @RequestBody ApprovalRequest request) {
        UUID tenant = tenant(jwt), user = user(jwt);
        String risk = enumValue(request.riskLevel(), List.of("MEDIUM", "HIGH", "CRITICAL"), "RISK_LEVEL_INVALID");
        List<ApprovalView> existing = jdbc.query("SELECT * FROM action_approval WHERE tenant_id=? AND task_id=? AND idempotency_key=?",
                (rs, row) -> view(rs), tenant, taskId, idempotencyKey);
        if (!existing.isEmpty()) return ApiResponse.ok(existing.get(0));
        UUID device;
        try {
            device = jdbc.queryForObject("SELECT t.assigned_device_id FROM agent_task t JOIN device d ON d.id=t.assigned_device_id AND d.tenant_id=t.tenant_id WHERE t.id=? AND t.tenant_id=? AND t.status='RUNNING' AND d.owner_user_id=? AND d.status<>'REVOKED'",
                    UUID.class, taskId, tenant, user);
        } catch (EmptyResultDataAccessException missing) {
            throw new ApiException(HttpStatus.CONFLICT, "TASK_NOT_RUNNING", "任务未在当前用户的有效设备上执行");
        }
        OffsetDateTime now = now();
        UUID id = UUID.randomUUID();
        String argumentHash = fingerprint(request.actionType().trim(), request.arguments());
        jdbc.update("INSERT INTO action_approval(id,tenant_id,task_id,device_id,requested_by,action_type,risk_level,description,arguments_json,status,idempotency_key,expires_at,created_at,argument_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                id, tenant, taskId, device, user, request.actionType().trim(), risk, request.description().trim(),
                encode(request.arguments()), "PENDING", idempotencyKey, now.plusMinutes(APPROVAL_MINUTES), now, argumentHash);
        audit(tenant, "DEVICE", device.toString(), device, "APPROVAL_REQUEST", id, "SUCCESS");
        return ApiResponse.ok(find(tenant, id));
    }

    @GetMapping("/approvals")
    @Transactional
    ApiResponse<List<ApprovalView>> list(@AuthenticationPrincipal Jwt jwt,
            @RequestParam(defaultValue="PENDING") String status, @RequestParam(defaultValue="50") int limit) {
        UUID tenant = tenant(jwt);
        expire(tenant);
        String normalized = enumValue(status, List.of("PENDING", "APPROVED", "REJECTED", "EXPIRED", "CONSUMED"), "APPROVAL_STATUS_INVALID");
        return ApiResponse.ok(jdbc.query("SELECT * FROM action_approval WHERE tenant_id=? AND status=? ORDER BY created_at DESC LIMIT ?",
                (rs, row) -> view(rs), tenant, normalized, Math.max(1, Math.min(limit, 100))));
    }

    @PostMapping("/approvals/{approvalId}/decision")
    @Transactional
    ApiResponse<ApprovalView> decide(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID approvalId,
            @Valid @RequestBody DecisionRequest request) {
        UUID tenant = tenant(jwt), user = user(jwt);
        expire(tenant);
        Integer allowed = jdbc.queryForObject("SELECT COUNT(*) FROM action_approval a JOIN agent_task t ON t.id=a.task_id JOIN tenant_member m ON m.tenant_id=a.tenant_id AND m.user_id=? AND m.status='ACTIVE' WHERE a.id=? AND a.tenant_id=? AND (t.requested_by=? OR m.role IN ('OWNER','ADMIN'))",
                Integer.class, user, approvalId, tenant, user);
        if (allowed == null || allowed == 0) {
            throw new ApiException(HttpStatus.FORBIDDEN, "APPROVAL_FORBIDDEN", "只有任务发起人或空间管理员可以处理审批");
        }
        String decision = enumValue(request.decision(), List.of("APPROVE", "REJECT"), "APPROVAL_DECISION_INVALID");
        String status = "APPROVE".equals(decision) ? "APPROVED" : "REJECTED";
        OffsetDateTime now = now();
        int updated = jdbc.update("UPDATE action_approval SET status=?,decided_by=?,decision_note=?,decided_at=?,version=version+1 WHERE id=? AND tenant_id=? AND status='PENDING' AND expires_at>?",
                status, user, trimNullable(request.note()), now, approvalId, tenant, now);
        if (updated != 1) throw new ApiException(HttpStatus.CONFLICT, "APPROVAL_NOT_PENDING", "审批不存在、已处理或已过期");
        audit(tenant, "USER", user.toString(), null, "APPROVAL_" + decision, approvalId, "SUCCESS");
        return ApiResponse.ok(find(tenant, approvalId));
    }

    @PostMapping("/approvals/{approvalId}/consume")
    @Transactional
    ApiResponse<ApprovalView> consume(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID approvalId,
            @Valid @RequestBody ConsumeRequest request) {
        UUID tenant = tenant(jwt), user = user(jwt);
        expire(tenant);
        OffsetDateTime now = now();
        String expectedHash = fingerprint(request.actionType().trim(), request.arguments());
        int updated = jdbc.update("UPDATE action_approval a SET status='CONSUMED',consumed_at=?,version=version+1 WHERE a.id=? AND a.tenant_id=? AND a.status='APPROVED' AND a.expires_at>? AND a.argument_hash=? AND EXISTS (SELECT 1 FROM agent_task t JOIN device d ON d.id=t.assigned_device_id AND d.tenant_id=t.tenant_id WHERE t.id=a.task_id AND t.tenant_id=a.tenant_id AND t.status='RUNNING' AND d.id=a.device_id AND d.owner_user_id=? AND d.status<>'REVOKED')",
                now, approvalId, tenant, now, expectedHash, user);
        if (updated != 1) throw new ApiException(HttpStatus.CONFLICT, "APPROVAL_CONSUME_INVALID",
                "审批未获批准、已消费、已过期，或动作参数发生变化");
        ApprovalView approval = find(tenant, approvalId);
        audit(tenant, "DEVICE", approval.deviceId().toString(), approval.deviceId(), "APPROVAL_CONSUME", approvalId, "SUCCESS");
        return ApiResponse.ok(approval);
    }

    private void expire(UUID tenant) {
        jdbc.update("UPDATE action_approval SET status='EXPIRED',version=version+1 WHERE tenant_id=? AND status='PENDING' AND expires_at<=?", tenant, now());
    }
    private ApprovalView find(UUID tenant, UUID id) {
        try { return jdbc.queryForObject("SELECT * FROM action_approval WHERE id=? AND tenant_id=?", (rs, row) -> view(rs), id, tenant); }
        catch (EmptyResultDataAccessException missing) { throw new ApiException(HttpStatus.NOT_FOUND, "APPROVAL_NOT_FOUND", "审批不存在"); }
    }
    private ApprovalView view(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new ApprovalView(rs.getObject("id", UUID.class), rs.getObject("task_id", UUID.class),
                rs.getObject("device_id", UUID.class), rs.getString("action_type"), rs.getString("risk_level"),
                rs.getString("description"), decode(rs.getString("arguments_json")), rs.getString("status"),
                rs.getObject("expires_at", OffsetDateTime.class), rs.getObject("created_at", OffsetDateTime.class),
                rs.getObject("decided_at", OffsetDateTime.class), rs.getObject("consumed_at", OffsetDateTime.class),
                rs.getString("decision_note"));
    }
    private String enumValue(String raw, List<String> allowed, String code) {
        String value = String.valueOf(raw).trim().toUpperCase(Locale.ROOT);
        if (!allowed.contains(value)) throw new ApiException(HttpStatus.BAD_REQUEST, code, "枚举值不受支持");
        return value;
    }
    private String trimNullable(String value) { return value == null || value.isBlank() ? null : value.trim(); }
    private String encode(JsonNode value) { try { return json.writeValueAsString(value); } catch (JsonProcessingException e) { throw new IllegalArgumentException(e); } }
    private JsonNode decode(String value) { try { return json.readTree(value); } catch (JsonProcessingException e) { throw new IllegalStateException(e); } }
    private String fingerprint(String actionType, JsonNode arguments) {
        try {
            String material = actionType + "\n" + canonical(arguments);
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(material.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }
    private String canonical(JsonNode node) {
        if (node == null || node.isNull()) return "null";
        if (node.isArray()) {
            List<String> values = new ArrayList<>();
            node.forEach(value -> values.add(canonical(value)));
            return "[" + String.join(",", values) + "]";
        }
        if (node.isObject()) {
            List<String> names = new ArrayList<>();
            node.fieldNames().forEachRemaining(names::add);
            names.sort(String::compareTo);
            List<String> fields = new ArrayList<>();
            for (String name : names) fields.add(quote(name) + ":" + canonical(node.get(name)));
            return "{" + String.join(",", fields) + "}";
        }
        return node.toString();
    }
    private String quote(String value) { try { return json.writeValueAsString(value); } catch (JsonProcessingException e) { throw new IllegalArgumentException(e); } }
    private UUID tenant(Jwt jwt) { return UUID.fromString(jwt.getClaimAsString("tenant_id")); }
    private UUID user(Jwt jwt) { return UUID.fromString(jwt.getSubject()); }
    private OffsetDateTime now() { return OffsetDateTime.now(ZoneOffset.UTC); }
    private void audit(UUID tenant, String actorType, String actorId, UUID device, String action, UUID approval, String result) {
        jdbc.update("INSERT INTO audit_event(id,tenant_id,actor_type,actor_id,device_id,action,resource_type,resource_id,result,occurred_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenant, actorType, actorId, device, action, "APPROVAL", approval.toString(), result, now());
    }

    public record ApprovalRequest(@NotBlank @Size(max=120) String actionType,
            @NotBlank @Size(max=16) String riskLevel, @NotBlank @Size(max=500) String description,
            @NotNull JsonNode arguments) {}
    public record DecisionRequest(@NotBlank @Size(max=16) String decision, @Size(max=500) String note) {}
    public record ConsumeRequest(@NotBlank @Size(max=120) String actionType, @NotNull JsonNode arguments) {}
    public record ApprovalView(UUID id, UUID taskId, UUID deviceId, String actionType, String riskLevel,
            String description, JsonNode arguments, String status, OffsetDateTime expiresAt,
            OffsetDateTime createdAt, OffsetDateTime decidedAt, OffsetDateTime consumedAt, String decisionNote) {}
}
