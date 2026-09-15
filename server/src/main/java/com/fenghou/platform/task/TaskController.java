package com.fenghou.platform.task;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fenghou.platform.common.ApiException;
import com.fenghou.platform.common.ApiResponse;
import com.fenghou.platform.task.TaskQueryService.TaskEventView;
import com.fenghou.platform.task.TaskQueryService.TaskView;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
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
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/tasks")
public class TaskController {
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final TaskQueryService tasks;
    private final TaskStreamHub hub;

    public TaskController(JdbcTemplate jdbc, ObjectMapper json, TaskQueryService tasks, TaskStreamHub hub) {
        this.jdbc = jdbc;
        this.json = json;
        this.tasks = tasks;
        this.hub = hub;
    }

    @PostMapping
    @Transactional
    ApiResponse<TaskView> create(@AuthenticationPrincipal Jwt jwt,
            @RequestHeader("Idempotency-Key") @NotBlank @Size(max=80) String idempotencyKey,
            @Valid @RequestBody CreateTaskRequest request) {
        UUID tenant = tenant(jwt);
        List<TaskView> existing = jdbc.query("SELECT * FROM agent_task WHERE tenant_id=? AND idempotency_key=?",
                tasks.viewMapper(), tenant, idempotencyKey);
        if (!existing.isEmpty()) return ApiResponse.ok(existing.get(0));
        Integer agentVersion;
        try {
            agentVersion = jdbc.queryForObject("SELECT current_version FROM agent_asset WHERE id=? AND tenant_id=? AND status='PUBLISHED'",
                    Integer.class, request.agentId(), tenant);
        } catch (EmptyResultDataAccessException missing) {
            throw new ApiException(HttpStatus.CONFLICT, "AGENT_NOT_PUBLISHED", "智能体不存在或尚未发布");
        }
        if (request.deviceId() != null && jdbc.queryForObject("SELECT COUNT(*) FROM device WHERE id=? AND tenant_id=? AND status<>'REVOKED'", Integer.class, request.deviceId(), tenant) == 0) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "DEVICE_UNAVAILABLE", "执行设备不存在或已注销");
        }
        UUID id = UUID.randomUUID(), user = UUID.fromString(jwt.getSubject());
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        jdbc.update("INSERT INTO agent_task(id,tenant_id,agent_id,agent_version,requested_by,assigned_device_id,status,input_json,idempotency_key,created_at,updated_at,required_capabilities_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                id, tenant, request.agentId(), agentVersion, user, request.deviceId(), "QUEUED", encode(request.input()), idempotencyKey, now, now, encode(request.requiredCapabilities()));
        audit(tenant, user, "TASK_CREATE", id);
        TaskView created = tasks.task(tenant, id);
        // 提交后才推：否则桌面端收到通知立刻来认领，而那时这一行还没提交，认领会落空。
        TaskStreamHub.afterCommit(() -> {
            hub.publishTaskAvailable(tenant, request.deviceId(), available(created));
            hub.publishTaskStatus(tenant, id, created);
        });
        return ApiResponse.ok(created);
    }

    @GetMapping
    ApiResponse<List<TaskView>> list(@AuthenticationPrincipal Jwt jwt, @RequestParam(defaultValue="50") int limit) {
        return ApiResponse.ok(jdbc.query("SELECT * FROM agent_task WHERE tenant_id=? ORDER BY created_at DESC LIMIT ?",
                tasks.viewMapper(), tenant(jwt), Math.max(1, Math.min(limit, 100))));
    }

    @GetMapping("/{taskId}")
    ApiResponse<TaskView> get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId) {
        return ApiResponse.ok(tasks.task(tenant(jwt), taskId));
    }

    @GetMapping("/{taskId}/events")
    ApiResponse<List<TaskEventView>> events(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId,
            @RequestParam(defaultValue="100") int limit) {
        UUID tenant = tenant(jwt);
        tasks.task(tenant, taskId);
        return ApiResponse.ok(tasks.events(tenant, taskId, limit));
    }

    @PostMapping("/{taskId}/cancel")
    @Transactional
    ApiResponse<TaskView> cancel(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId) {
        UUID tenant = tenant(jwt), user = UUID.fromString(jwt.getSubject());
        Integer allowed = jdbc.queryForObject("SELECT COUNT(*) FROM agent_task t JOIN tenant_member m ON m.tenant_id=t.tenant_id AND m.user_id=? AND m.status='ACTIVE' WHERE t.id=? AND t.tenant_id=? AND (t.requested_by=? OR m.role IN ('OWNER','ADMIN'))", Integer.class, user, taskId, tenant, user);
        if (allowed == null || allowed == 0) throw new ApiException(HttpStatus.FORBIDDEN, "TASK_CANCEL_FORBIDDEN", "没有取消该任务的权限");
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        int updated = jdbc.update("UPDATE agent_task SET status='CANCELLED',completed_at=?,lease_token_hash=NULL,lease_expires_at=NULL,updated_at=?,version=version+1 WHERE id=? AND tenant_id=? AND status IN ('QUEUED','DISPATCHED','RUNNING')",
                now, now, taskId, tenant);
        if (updated == 0) throw new ApiException(HttpStatus.CONFLICT, "TASK_NOT_CANCELLABLE", "任务不存在或当前状态不能取消");
        audit(tenant, user, "TASK_CANCEL", taskId);
        TaskView cancelled = tasks.task(tenant, taskId);
        // 订阅方收到事件后会先中断本地执行，再自行删除排队任务，因此取消必须及时送达。
        TaskStreamHub.afterCommit(() -> hub.publishTaskStatus(tenant, taskId, cancelled));
        return ApiResponse.ok(cancelled);
    }

    @PostMapping("/{taskId}/retry")
    @Transactional
    ApiResponse<TaskView> retry(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId) {
        UUID tenant = tenant(jwt), user = UUID.fromString(jwt.getSubject());
        Integer allowed = jdbc.queryForObject("SELECT COUNT(*) FROM agent_task t JOIN tenant_member m ON m.tenant_id=t.tenant_id AND m.user_id=? AND m.status='ACTIVE' WHERE t.id=? AND t.tenant_id=? AND (t.requested_by=? OR m.role IN ('OWNER','ADMIN'))", Integer.class, user, taskId, tenant, user);
        if (allowed == null || allowed == 0) throw new ApiException(HttpStatus.FORBIDDEN, "TASK_RETRY_FORBIDDEN", "没有重试该任务的权限");
        int updated = jdbc.update("UPDATE agent_task SET status='QUEUED',assigned_device_id=assigned_device_id,result_json=NULL,error_code=NULL,started_at=NULL,completed_at=NULL,lease_token_hash=NULL,lease_expires_at=NULL,next_attempt_at=NULL,retry_count=retry_count+1,updated_at=?,version=version+1 WHERE id=? AND tenant_id=? AND status='FAILED' AND retry_count<max_retries", OffsetDateTime.now(ZoneOffset.UTC), taskId, tenant);
        if (updated != 1) throw new ApiException(HttpStatus.CONFLICT, "TASK_NOT_RETRYABLE", "任务不是失败状态或已达到最大重试次数");
        audit(tenant, user, "TASK_RETRY", taskId);
        TaskView retried = tasks.task(tenant, taskId);
        TaskStreamHub.afterCommit(() -> {
            hub.publishTaskAvailable(tenant, retried.deviceId(), available(retried));
            hub.publishTaskStatus(tenant, taskId, retried);
        });
        return ApiResponse.ok(retried);
    }

    /** 设备流的唤醒载荷：只带执行节点判断「要不要起身」所需的最少字段。 */
    static Map<String, Object> available(TaskView task) {
        Map<String, Object> payload = new java.util.LinkedHashMap<>();
        payload.put("taskId", task.id().toString());
        payload.put("agentId", task.agentId().toString());
        payload.put("status", task.status());
        payload.put("deviceId", task.deviceId() == null ? null : task.deviceId().toString());
        return payload;
    }

    private String encode(JsonNode value) { try { return json.writeValueAsString(value); } catch (JsonProcessingException e) { throw new IllegalArgumentException(e); } }
    private String encode(List<String> values) { try { return json.writeValueAsString(values == null ? List.of() : values.stream().map(String::trim).filter(v -> v.matches("[A-Za-z0-9_.-]{1,40}")).distinct().limit(50).toList()); } catch (JsonProcessingException e) { throw new IllegalArgumentException(e); } }
    private UUID tenant(Jwt jwt) { return UUID.fromString(jwt.getClaimAsString("tenant_id")); }
    private void audit(UUID tenant, UUID actor, String action, UUID task) {
        jdbc.update("INSERT INTO audit_event(id,tenant_id,actor_type,actor_id,action,resource_type,resource_id,result,occurred_at) VALUES (?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenant, "USER", actor.toString(), action, "TASK", task.toString(), "SUCCESS", OffsetDateTime.now(ZoneOffset.UTC));
    }
    public record CreateTaskRequest(@NotNull UUID agentId, UUID deviceId, @NotNull JsonNode input, List<String> requiredCapabilities) {
        public CreateTaskRequest { if (requiredCapabilities == null) requiredCapabilities = List.of(); }
    }
}
