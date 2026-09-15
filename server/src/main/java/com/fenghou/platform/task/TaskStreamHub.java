package com.fenghou.platform.task;

import com.fenghou.platform.common.ApiException;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.util.Collections;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * 流式推送中枢（对应开发计划的 M-Stream）。
 *
 * 两条流：
 *   1. 设备流 —— 面向桌面执行节点。任务变得可认领时推送 task.available，
 *      桌面端据此立即发起认领，取代「最长等一个轮询周期」的延迟。
 *   2. 任务流 —— 面向小程序与桌面控制台。推送任务状态变更与执行事件，
 *      取代「按秒轮询任务与事件两个接口」。
 *
 * 三条关键约定：
 *   - **提交后才发布**。在事务里发布会让订阅方立刻回查，而那时数据尚未提交，
 *     订阅方会查不到东西、以为丢了事件（表现为「要等下一次轮询才动」）。
 *   - **订阅先于快照**。先登记订阅、再在同一把锁里发快照，保证发布方看到的顺序
 *     要么是「没看到订阅（快照已包含该事件）」、要么是「等快照发完再发事件」。
 *   - **至少一次**。事件可能重复，订阅方必须幂等（按 id 去重或直接重取）。
 */
@Component
public class TaskStreamHub {
    private static final Logger log = LoggerFactory.getLogger(TaskStreamHub.class);

    private final boolean enabled;
    private final long taskTimeoutMs;
    private final long deviceTimeoutMs;
    private final long pingIntervalMs;
    private final int maxTaskSubscribers;
    private final int maxTenantDevices;

    /** 任务订阅：taskId → 订阅者 */
    private final Map<UUID, Set<Subscriber>> taskSubscribers = new ConcurrentHashMap<>();
    /** 设备订阅：tenantId → 订阅者（每个订阅者绑定一个 deviceId） */
    private final Map<UUID, Set<Subscriber>> deviceSubscribers = new ConcurrentHashMap<>();

    private final ScheduledExecutorService pinger = Executors.newSingleThreadScheduledExecutor(runnable -> {
        Thread thread = new Thread(runnable, "task-stream-ping");
        thread.setDaemon(true);
        return thread;
    });

    public TaskStreamHub(
            @Value("${fenghou.stream.enabled:true}") boolean enabled,
            @Value("${fenghou.stream.task-timeout-ms:900000}") long taskTimeoutMs,
            @Value("${fenghou.stream.device-timeout-ms:900000}") long deviceTimeoutMs,
            @Value("${fenghou.stream.ping-interval-ms:20000}") long pingIntervalMs,
            @Value("${fenghou.stream.max-task-subscribers:8}") int maxTaskSubscribers,
            @Value("${fenghou.stream.max-tenant-devices:32}") int maxTenantDevices) {
        this.enabled = enabled;
        this.taskTimeoutMs = Math.max(1_000, taskTimeoutMs);
        this.deviceTimeoutMs = Math.max(1_000, deviceTimeoutMs);
        this.pingIntervalMs = Math.max(1_000, pingIntervalMs);
        this.maxTaskSubscribers = Math.max(1, maxTaskSubscribers);
        this.maxTenantDevices = Math.max(1, maxTenantDevices);
        if (enabled) {
            pinger.scheduleAtFixedRate(this::pingAll, pingIntervalMs, pingIntervalMs, TimeUnit.MILLISECONDS);
        }
    }

    public boolean enabled() {
        return enabled;
    }

    public void requireEnabled() {
        if (!enabled) throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "STREAM_DISABLED", "服务端已关闭流式推送，请使用轮询");
    }

    /**
     * 订阅某个任务的状态流。
     * snapshotSupplier 在订阅登记之后、持有订阅锁的情况下调用，保证不漏事件也不乱序。
     */
    public SseEmitter subscribeTask(UUID tenantId, UUID taskId, Supplier<Object> snapshotSupplier) {
        requireEnabled();
        Subscriber subscriber = new Subscriber(new SseEmitter(taskTimeoutMs), tenantId, null);
        register(taskSubscribers, taskId, subscriber, maxTaskSubscribers, "该任务的订阅数已达上限");
        return start(subscriber, snapshotSupplier);
    }

    /**
     * 订阅某个设备的可认领任务流。
     * 只推送「指派给本设备」或「尚未指派设备」的任务，避免同一租户下多台设备被无谓唤醒。
     */
    public SseEmitter subscribeDeviceFeed(UUID tenantId, UUID deviceId, Supplier<Object> readySupplier) {
        requireEnabled();
        Subscriber subscriber = new Subscriber(new SseEmitter(deviceTimeoutMs), tenantId, deviceId);
        register(deviceSubscribers, tenantId, subscriber, maxTenantDevices, "该租户的在线订阅数已达上限");
        return start(subscriber, readySupplier);
    }

    /** 任务状态变更（QUEUED / DISPATCHED / RUNNING / SUCCEEDED / FAILED / CANCELLED）。 */
    public void publishTaskStatus(UUID tenantId, UUID taskId, Object payload) {
        dispatch(taskSubscribers.get(taskId), "status", payload);
    }

    /** 执行过程中的事件（工具调用、审批等待等）。 */
    public void publishTaskEvent(UUID tenantId, UUID taskId, Object payload) {
        dispatch(taskSubscribers.get(taskId), "event", payload);
    }

    /** 有任务变得可认领：通知该租户下相关的执行节点立即来取。 */
    public void publishTaskAvailable(UUID tenantId, UUID assignedDeviceId, Object payload) {
        Set<Subscriber> targets = deviceSubscribers.get(tenantId);
        if (targets == null || targets.isEmpty()) return;
        for (Subscriber subscriber : targets) {
            if (assignedDeviceId != null && !assignedDeviceId.equals(subscriber.deviceId)) continue;
            send(subscriber, "task.available", payload);
        }
    }

    /**
     * 事务提交后再执行的包装。
     * 没有活动事务时立即执行 —— 例如纯查询路径或测试里直接调用。
     */
    public static void afterCommit(Runnable action) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            action.run();
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void afterCommit() { action.run(); }
        });
    }

    private SseEmitter start(Subscriber subscriber, Supplier<Object> snapshotSupplier) {
        SseEmitter emitter = subscriber.emitter;
        emitter.onCompletion(() -> remove(subscriber));
        emitter.onTimeout(() -> {
            remove(subscriber);
            emitter.complete();
        });
        emitter.onError(error -> remove(subscriber));
        // 登记之后、发快照之前可能已有事件在排队，用同一把锁保证快照先出去。
        synchronized (subscriber.lock) {
            Object snapshot;
            try {
                snapshot = snapshotSupplier.get();
            } catch (RuntimeException failure) {
                // 快照取不到（任务不存在、越权、库出错）就别留下一个收不到任何东西的空订阅。
                remove(subscriber);
                throw failure;
            }
            sendLocked(subscriber, "snapshot", snapshot);
        }
        return emitter;
    }

    private void register(Map<UUID, Set<Subscriber>> registry, UUID key, Subscriber subscriber, int limit, String message) {
        Set<Subscriber> target = registry.computeIfAbsent(key, ignored -> Collections.newSetFromMap(new ConcurrentHashMap<>()));
        // 先按当前存活数判断上限，再登记，避免并发下超卖。
        synchronized (target) {
            if (target.size() >= limit) throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "STREAM_SUBSCRIBER_LIMIT", message);
            target.add(subscriber);
        }
    }

    private void remove(Subscriber subscriber) {
        if (!subscriber.closed.compareAndSet(false, true)) return;
        for (Map<UUID, Set<Subscriber>> registry : new Map[] { taskSubscribers, deviceSubscribers }) {
            registry.values().forEach(set -> set.remove(subscriber));
        }
        subscriber.emitter.complete();
    }

    private void dispatch(Set<Subscriber> targets, String event, Object payload) {
        if (targets == null || targets.isEmpty() || payload == null) return;
        for (Subscriber subscriber : targets) send(subscriber, event, payload);
    }

    private void send(Subscriber subscriber, String event, Object payload) {
        synchronized (subscriber.lock) {
            sendLocked(subscriber, event, payload);
        }
    }

    private void sendLocked(Subscriber subscriber, String event, Object payload) {
        if (subscriber.closed.get()) return;
        try {
            subscriber.emitter.send(SseEmitter.event().name(event).data(payload, MediaType.APPLICATION_JSON));
        } catch (IOException | IllegalStateException gone) {
            // 订阅方已断开（切网、杀进程、超时）。这里静默清理，不当作业务错误。
            remove(subscriber);
        }
    }

    /** 心跳：既防止反向代理掐掉空闲连接，也让客户端能据此判断链路是否还活着。 */
    private void pingAll() {
        Object payload = Map.of("intervalMs", pingIntervalMs, "at", System.currentTimeMillis());
        for (Set<Subscriber> set : taskSubscribers.values()) {
            for (Subscriber subscriber : set) send(subscriber, "ping", payload);
        }
        for (Set<Subscriber> set : deviceSubscribers.values()) {
            for (Subscriber subscriber : set) send(subscriber, "ping", payload);
        }
    }

    @PreDestroy
    void shutdown() {
        pinger.shutdownNow();
        for (Set<Subscriber> set : taskSubscribers.values()) set.forEach(s -> s.emitter.complete());
        for (Set<Subscriber> set : deviceSubscribers.values()) set.forEach(s -> s.emitter.complete());
    }

    private static final class Subscriber {
        final SseEmitter emitter;
        final UUID tenantId;
        final UUID deviceId;
        final Object lock = new Object();
        final AtomicBoolean closed = new AtomicBoolean(false);

        Subscriber(SseEmitter emitter, UUID tenantId, UUID deviceId) {
            this.emitter = emitter;
            this.tenantId = tenantId;
            this.deviceId = deviceId;
        }
    }
}
