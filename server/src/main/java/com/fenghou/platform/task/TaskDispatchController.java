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
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import java.util.Set;
import java.util.HashSet;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
public class TaskDispatchController {
    private static final int LEASE_MINUTES = 5;
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final TaskQueryService tasks;
    private final TaskStreamHub hub;

    public TaskDispatchController(JdbcTemplate jdbc, ObjectMapper json, TaskQueryService tasks, TaskStreamHub hub) {
        this.jdbc = jdbc;
        this.json = json;
        this.tasks = tasks;
        this.hub = hub;
    }

    @PostMapping("/devices/{deviceId}/tasks/claim")
    @Transactional
    ApiResponse<ClaimResult> claim(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID deviceId) {
        UUID tenant = tenant(jwt);
        UUID user = UUID.fromString(jwt.getSubject());
        tasks.requireOwnedDevice(tenant, user, deviceId);
        OffsetDateTime now = now();
        // 客户端崩溃、断网或被强制关闭后，过期租约不能永久占住任务。
        // 回收时保留任务输入与历史结果，只清掉本次执行凭据；达到上限的任务转为失败，等待人工处理。
        // 先把受影响的 task 取出来：它们会被重新排队或转为失败，两种结果都要主动推给订阅方 ——
        // 否则在「以推送为主、轮询为辅」之后，掉线设备的任务要等到下一次兜底轮询才会被发现。
        List<ExpiredLease> expiring = jdbc.query(
                "SELECT id,assigned_device_id,retry_count,max_retries FROM agent_task WHERE tenant_id=? AND status IN ('DISPATCHED','RUNNING') AND lease_expires_at<=?",
                (rs, row) -> new ExpiredLease(rs.getObject("id", UUID.class), rs.getObject("assigned_device_id", UUID.class),
                        rs.getInt("retry_count"), rs.getInt("max_retries")), tenant, now);
        jdbc.update("UPDATE agent_task SET status=CASE WHEN retry_count<max_retries THEN 'QUEUED' ELSE 'FAILED' END,error_code='TASK_LEASE_EXPIRED',lease_token_hash=NULL,lease_expires_at=NULL,next_attempt_at=NULL,updated_at=?,completed_at=CASE WHEN retry_count<max_retries THEN NULL ELSE ? END,retry_count=retry_count+1,version=version+1 WHERE tenant_id=? AND status IN ('DISPATCHED','RUNNING') AND lease_expires_at<=?",
                now, now, tenant, now);
        for (ExpiredLease expired : expiring) {
            boolean requeued = expired.retryCount() < expired.maxRetries();
            TaskView view = tasks.task(tenant, expired.taskId());
            TaskStreamHub.afterCommit(() -> {
                if (requeued) hub.publishTaskAvailable(tenant, expired.deviceId(), TaskController.available(view));
                hub.publishTaskStatus(tenant, expired.taskId(), view);
            });
        }
        List<UUID> candidates = jdbc.query(
                "SELECT t.id FROM agent_task t LEFT JOIN device d ON d.id=t.assigned_device_id AND d.tenant_id=t.tenant_id JOIN device current_device ON current_device.id=? AND current_device.tenant_id=t.tenant_id WHERE t.tenant_id=? AND t.status='QUEUED' AND (t.next_attempt_at IS NULL OR t.next_attempt_at<=?) AND (t.assigned_device_id IS NULL OR t.assigned_device_id=? OR d.status='REVOKED' OR d.last_seen_at<?) AND NOT EXISTS (SELECT 1 FROM device preferred WHERE preferred.tenant_id=t.tenant_id AND preferred.status<>'REVOKED' AND preferred.priority>current_device.priority AND preferred.last_seen_at>=?) ORDER BY t.created_at LIMIT 20",
                (rs, row) -> rs.getObject("id", UUID.class), deviceId, tenant, now, deviceId, now.minusSeconds(120), now.minusSeconds(120));
        Set<String> deviceCapabilities = capabilities(jdbc.queryForObject("SELECT capabilities_json FROM device WHERE id=? AND tenant_id=?", String.class, deviceId, tenant));
        for (UUID taskId : candidates) {
            Set<String> required = capabilities(jdbc.queryForObject("SELECT required_capabilities_json FROM agent_task WHERE id=? AND tenant_id=?", String.class, taskId, tenant));
            if (!deviceCapabilities.containsAll(required)) continue;
            String lease = UUID.randomUUID() + "." + UUID.randomUUID();
            int updated = jdbc.update("UPDATE agent_task SET assigned_device_id=?,status='DISPATCHED',lease_token_hash=?,lease_expires_at=?,updated_at=?,version=version+1 WHERE id=? AND tenant_id=? AND status='QUEUED'",
                    deviceId, hash(lease), now.plusMinutes(LEASE_MINUTES), now, taskId, tenant);
            if (updated == 1) {
                audit(tenant, deviceId, "TASK_CLAIM", taskId);
                TaskView view = tasks.task(tenant, taskId);
                // 认领成功要推给任务订阅方：手机端据此从「排队中」切到「执行中」，不必再靠轮询发现。
                TaskStreamHub.afterCommit(() -> hub.publishTaskStatus(tenant, taskId, view));
                return ApiResponse.ok(new ClaimResult(true, lease, execution(tenant, taskId)));
            }
        }
        return ApiResponse.ok(new ClaimResult(false, null, null));
    }

    @PostMapping("/tasks/{taskId}/start")
    @Transactional
    ApiResponse<ExecutionTask> start(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId,
            @RequestHeader("X-Task-Lease") String lease) {
        UUID tenant = tenant(jwt);
        OffsetDateTime now = now();
        int updated = jdbc.update("UPDATE agent_task SET status='RUNNING',started_at=COALESCE(started_at,?),lease_expires_at=?,updated_at=?,version=version+1 WHERE id=? AND tenant_id=? AND status='DISPATCHED' AND lease_token_hash=? AND lease_expires_at>?",
                now, now.plusMinutes(LEASE_MINUTES), now, taskId, tenant, hash(lease), now);
        if (updated != 1) throw transitionError();
        ExecutionTask task = execution(tenant, taskId);
        audit(tenant, task.deviceId(), "TASK_START", taskId);
        publishStatus(tenant, taskId);
        return ApiResponse.ok(task);
    }

    @PostMapping("/tasks/{taskId}/complete")
    @Transactional
    ApiResponse<ExecutionTask> complete(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId,
            @RequestHeader("X-Task-Lease") String lease, @Valid @RequestBody CompleteRequest request) {
        UUID tenant = tenant(jwt);
        OffsetDateTime now = now();
        int updated = jdbc.update("UPDATE agent_task SET status='SUCCEEDED',result_json=?,error_code=NULL,completed_at=?,updated_at=?,lease_token_hash=NULL,lease_expires_at=NULL,version=version+1 WHERE id=? AND tenant_id=? AND status='RUNNING' AND lease_token_hash=? AND lease_expires_at>?",
                encode(request.result()), now, now, taskId, tenant, hash(lease), now);
        if (updated != 1) throw transitionError();
        ExecutionTask task = execution(tenant, taskId);
        audit(tenant, task.deviceId(), "TASK_COMPLETE", taskId);
        // 完成事件带上完整 TaskView（含 result）：订阅方拿到即可直接渲染最终答复，无需再补一次查询。
        publishStatus(tenant, taskId);
        return ApiResponse.ok(task);
    }

    @PostMapping("/tasks/{taskId}/lease/renew")
    @Transactional
    ApiResponse<ExecutionTask> renewLease(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId,
            @RequestHeader("X-Task-Lease") String lease) {
        UUID tenant = tenant(jwt);
        OffsetDateTime now = now();
        int updated = jdbc.update("UPDATE agent_task SET lease_expires_at=?,updated_at=?,version=version+1 WHERE id=? AND tenant_id=? AND status='RUNNING' AND lease_token_hash=? AND lease_expires_at>?",
                now.plusMinutes(LEASE_MINUTES), now, taskId, tenant, hash(lease), now);
        if (updated != 1) throw transitionError();
        ExecutionTask task = execution(tenant, taskId);
        audit(tenant, task.deviceId(), "TASK_LEASE_RENEW", taskId);
        return ApiResponse.ok(task);
    }

    @PostMapping("/tasks/{taskId}/events")
    @Transactional
    ApiResponse<EventAccepted> event(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId,
            @RequestHeader("X-Task-Lease") String lease, @Valid @RequestBody EventRequest request) {
        UUID tenant = tenant(jwt);
        String type = request.eventType().trim().toUpperCase();
        if (!List.of("MODEL_STARTED", "TOOL_REQUESTED", "APPROVAL_WAITING", "APPROVAL_GRANTED",
                "TOOL_SUCCEEDED", "TOOL_FAILED", "MODEL_COMPLETED").contains(type)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "TASK_EVENT_INVALID", "任务事件类型不受支持");
        }
        UUID device = jdbc.query("SELECT assigned_device_id FROM agent_task WHERE id=? AND tenant_id=? AND status='RUNNING' AND lease_token_hash=? AND lease_expires_at>?",
                rs -> rs.next() ? rs.getObject(1, UUID.class) : null, taskId, tenant, hash(lease), now());
        if (device == null) throw transitionError();
        UUID eventId = UUID.randomUUID();
        OffsetDateTime occurredAt = now();
        jdbc.update("INSERT INTO task_execution_event(id,tenant_id,task_id,device_id,event_type,summary,details_json,occurred_at) VALUES (?,?,?,?,?,?,?,?)",
                eventId, tenant, taskId, device, type, request.summary().trim(),
                request.details() == null ? null : encode(request.details()), occurredAt);
        TaskEventView view = new TaskEventView(eventId, type, request.summary().trim(), request.details(), occurredAt);
        TaskStreamHub.afterCommit(() -> hub.publishTaskEvent(tenant, taskId, view));
        return ApiResponse.ok(new EventAccepted(eventId));
    }

    /**
     * 状态变更统一在这里推：先读最新的 TaskView，再等事务提交后广播，
     * 保证订阅方收到通知后回来查，看到的一定是已落库的状态。
     */
    private void publishStatus(UUID tenant, UUID taskId) {
        TaskView view = tasks.task(tenant, taskId);
        TaskStreamHub.afterCommit(() -> hub.publishTaskStatus(tenant, taskId, view));
    }

    @PostMapping("/tasks/{taskId}/fail")
    @Transactional
    ApiResponse<ExecutionTask> fail(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId,
            @RequestHeader("X-Task-Lease") String lease, @Valid @RequestBody FailRequest request) {
        UUID tenant = tenant(jwt);
        OffsetDateTime now = now();
        int updated = jdbc.update("UPDATE agent_task SET status='FAILED',result_json=?,error_code=?,completed_at=?,updated_at=?,lease_token_hash=NULL,lease_expires_at=NULL,version=version+1 WHERE id=? AND tenant_id=? AND status='RUNNING' AND lease_token_hash=? AND lease_expires_at>?",
                request.result() == null ? null : encode(request.result()), request.errorCode().trim(), now, now,
                taskId, tenant, hash(lease), now);
        if (updated != 1) throw transitionError();
        ExecutionTask task = execution(tenant, taskId);
        audit(tenant, task.deviceId(), "TASK_FAIL", taskId);
        publishStatus(tenant, taskId);
        return ApiResponse.ok(task);
    }

    private ExecutionTask execution(UUID tenant, UUID taskId) {
        return jdbc.queryForObject("SELECT t.*,v.system_prompt,v.model_config_json,v.tool_grants_json,v.knowledge_bindings_json FROM agent_task t JOIN agent_version v ON v.agent_id=t.agent_id AND v.tenant_id=t.tenant_id AND v.version_no=t.agent_version WHERE t.id=? AND t.tenant_id=?",
                (rs, row) -> new ExecutionTask(rs.getObject("id", UUID.class), rs.getObject("agent_id", UUID.class),
                        rs.getInt("agent_version"), rs.getObject("assigned_device_id", UUID.class), rs.getString("status"),
                        decode(rs.getString("input_json")), rs.getString("system_prompt"), decode(rs.getString("model_config_json")),
                        decode(rs.getString("tool_grants_json")), decode(rs.getString("knowledge_bindings_json")),
                        decodeNullable(rs.getString("result_json")), rs.getString("error_code"),
                        rs.getObject("started_at", OffsetDateTime.class), rs.getObject("completed_at", OffsetDateTime.class)), taskId, tenant);
    }

    private ApiException transitionError() {
        return new ApiException(HttpStatus.CONFLICT, "TASK_LEASE_INVALID", "任务状态、执行租约或租约有效期无效");
    }
    private OffsetDateTime now() { return OffsetDateTime.now(ZoneOffset.UTC); }
    private UUID tenant(Jwt jwt) { return UUID.fromString(jwt.getClaimAsString("tenant_id")); }
    private String encode(JsonNode value) { try { return json.writeValueAsString(value); } catch (JsonProcessingException e) { throw new IllegalArgumentException(e); } }
    private Set<String> capabilities(String value) { try { Set<String> out = new HashSet<>(); JsonNode node = json.readTree(value == null ? "[]" : value); if (node != null && node.isArray()) node.forEach(n -> { if (n.isTextual()) out.add(n.asText()); }); return out; } catch (JsonProcessingException e) { return Set.of(); } }
    private JsonNode decode(String value) { try { return json.readTree(value); } catch (JsonProcessingException e) { throw new IllegalStateException(e); } }
    private JsonNode decodeNullable(String value) { return value == null ? null : decode(value); }
    private String hash(String value) {
        if (value == null || value.isBlank()) return "";
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))); }
        catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }
    private void audit(UUID tenant, UUID device, String action, UUID task) {
        jdbc.update("INSERT INTO audit_event(id,tenant_id,actor_type,actor_id,device_id,action,resource_type,resource_id,result,occurred_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenant, "DEVICE", device.toString(), device, action, "TASK", task.toString(), "SUCCESS", now());
    }

    public record ClaimResult(boolean claimed, String leaseToken, ExecutionTask task) {}
    /** 租约过期回收前先记下来的任务快照：回收后需要据此决定是推「可认领」还是「已失败」。 */
    record ExpiredLease(UUID taskId, UUID deviceId, int retryCount, int maxRetries) {}
    public record CompleteRequest(@NotNull JsonNode result) {}
    public record FailRequest(@NotBlank @Size(max=80) String errorCode, JsonNode result) {}
    public record EventRequest(@NotBlank @Size(max=40) String eventType,
            @NotBlank @Size(max=300) String summary, JsonNode details) {}
    public record EventAccepted(UUID id) {}
    public record ExecutionTask(UUID id, UUID agentId, int agentVersion, UUID deviceId, String status, JsonNode input,
            String systemPrompt, JsonNode modelConfig, JsonNode toolGrants, JsonNode knowledgeBindings,
            JsonNode result, String errorCode, OffsetDateTime startedAt, OffsetDateTime completedAt) {}
}
