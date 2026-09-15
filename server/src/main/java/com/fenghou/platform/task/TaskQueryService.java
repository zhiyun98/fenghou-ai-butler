package com.fenghou.platform.task;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fenghou.platform.common.ApiException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;

/**
 * 任务与设备归属的读取入口。
 *
 * 抽出来的原因：任务视图与事件视图原先只在 TaskController 内部使用，
 * 加入流式端点后会有第二个消费方，复制一份行映射等于给以后留一个改漏的坑。
 */
@Service
public class TaskQueryService {
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    public TaskQueryService(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    public RowMapper<TaskView> viewMapper() {
        return (rs, row) -> view(rs);
    }

    public TaskView task(UUID tenant, UUID taskId) {
        try {
            return jdbc.queryForObject("SELECT * FROM agent_task WHERE id=? AND tenant_id=?", viewMapper(), taskId, tenant);
        } catch (EmptyResultDataAccessException missing) {
            throw new ApiException(HttpStatus.NOT_FOUND, "TASK_NOT_FOUND", "任务不存在");
        }
    }

    public List<TaskEventView> events(UUID tenant, UUID taskId, int limit) {
        return jdbc.query("SELECT * FROM task_execution_event WHERE tenant_id=? AND task_id=? ORDER BY occurred_at LIMIT ?",
                (rs, row) -> new TaskEventView(rs.getObject("id", UUID.class), rs.getString("event_type"),
                        rs.getString("summary"), decodeNullable(rs.getString("details_json")),
                        rs.getObject("occurred_at", OffsetDateTime.class)),
                tenant, taskId, Math.max(1, Math.min(limit, 200)));
    }

    /** 校验设备存在、未注销且属于当前用户；返回设备 id 便于链式使用。 */
    public UUID requireOwnedDevice(UUID tenant, UUID user, UUID device) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM device WHERE id=? AND tenant_id=? AND owner_user_id=? AND status<>'REVOKED'",
                Integer.class, device, tenant, user);
        if (count == null || count == 0) {
            throw new ApiException(HttpStatus.NOT_FOUND, "DEVICE_NOT_FOUND", "设备不存在或不属于当前用户");
        }
        return device;
    }

    private TaskView view(ResultSet rs) throws SQLException {
        return new TaskView(rs.getObject("id", UUID.class), rs.getObject("agent_id", UUID.class), rs.getInt("agent_version"),
                rs.getObject("assigned_device_id", UUID.class), rs.getString("status"), decode(rs.getString("input_json")),
                decodeNullable(rs.getString("result_json")), rs.getString("error_code"), rs.getString("idempotency_key"),
                rs.getObject("created_at", OffsetDateTime.class), rs.getObject("started_at", OffsetDateTime.class),
                rs.getObject("completed_at", OffsetDateTime.class));
    }

    private JsonNode decode(String value) {
        try {
            return json.readTree(value);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    private JsonNode decodeNullable(String value) {
        return value == null ? null : decode(value);
    }

    public record TaskView(UUID id, UUID agentId, int agentVersion, UUID deviceId, String status, JsonNode input,
            JsonNode result, String errorCode, String idempotencyKey, OffsetDateTime createdAt,
            OffsetDateTime startedAt, OffsetDateTime completedAt) {}

    public record TaskEventView(UUID id, String eventType, String summary, JsonNode details, OffsetDateTime occurredAt) {}
}
