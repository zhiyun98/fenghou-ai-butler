package com.fenghou.platform.task;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * 流式推送端点（对应开发计划的 M-Stream）。
 *
 * 用 SSE 而不是 WebSocket：这里只有服务端单向推、客户端只需读，
 * 且 SSE 直接复用现有的 JWT 鉴权与 HTTP 基础设施，运维上不需要额外放行与心跳保活配置。
 *
 * 连接建立后先发一条 snapshot（当前全量状态），之后是增量事件。
 * 客户端重连不需要带游标：重新拿一次 snapshot 即可自愈 —— 这也是断线补偿能简化成「重连即复查」的原因。
 */
@RestController
@RequestMapping("/api/v1")
public class TaskStreamController {
    private final TaskQueryService tasks;
    private final TaskStreamHub hub;
    private final long pingIntervalMs;

    public TaskStreamController(TaskQueryService tasks, TaskStreamHub hub,
            @Value("${fenghou.stream.ping-interval-ms:20000}") long pingIntervalMs) {
        this.tasks = tasks;
        this.hub = hub;
        this.pingIntervalMs = pingIntervalMs;
    }

    /** 单个任务的状态流：状态变更 + 执行事件。 */
    @GetMapping("/tasks/{taskId}/stream")
    SseEmitter taskStream(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID taskId) {
        UUID tenant = tenant(jwt);
        // 快照里带上全量信息：订阅方不必再补一次 REST 查询，也天然完成了重连后的状态对齐。
        return hub.subscribeTask(tenant, taskId, () -> Map.of(
                "task", tasks.task(tenant, taskId),
                "events", tasks.events(tenant, taskId, 200),
                "pingIntervalMs", pingIntervalMs,
                "serverTime", Instant.now().toString()));
    }

    /** 设备可认领任务流：有新任务下发时立刻唤醒执行节点，取代固定周期轮询。 */
    @GetMapping("/devices/{deviceId}/stream")
    SseEmitter deviceStream(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID deviceId) {
        UUID tenant = tenant(jwt);
        UUID user = UUID.fromString(jwt.getSubject());
        tasks.requireOwnedDevice(tenant, user, deviceId);
        return hub.subscribeDeviceFeed(tenant, deviceId, () -> Map.of(
                "deviceId", deviceId.toString(),
                "pingIntervalMs", pingIntervalMs,
                "serverTime", Instant.now().toString()));
    }

    private UUID tenant(Jwt jwt) {
        return UUID.fromString(jwt.getClaimAsString("tenant_id"));
    }
}
