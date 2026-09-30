package com.fenghou.platform.agent;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fenghou.platform.common.ApiException;
import com.fenghou.platform.common.ApiResponse;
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
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/agents")
public class AgentController {
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    public AgentController(JdbcTemplate jdbc, ObjectMapper json) { this.jdbc = jdbc; this.json = json; }

    @GetMapping
    ApiResponse<List<AgentView>> list(@AuthenticationPrincipal Jwt jwt) {
        return ApiResponse.ok(jdbc.query("SELECT id,owner_user_id,name,description,status,current_version,builtin_key,created_at,updated_at FROM agent_asset WHERE tenant_id=? AND status<>'ARCHIVED' ORDER BY updated_at DESC",
                (rs, row) -> view(rs), tenant(jwt)));
    }

    @GetMapping("/{agentId}")
    ApiResponse<AgentDetail> get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID agentId) {
        return ApiResponse.ok(detail(tenant(jwt), agentId));
    }

    @PostMapping
    @Transactional
    ApiResponse<AgentDetail> create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody SaveAgentRequest request) {
        UUID id = UUID.randomUUID(), tenant = tenant(jwt), user = user(jwt);
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        jdbc.update("INSERT INTO agent_asset(id,tenant_id,owner_user_id,name,description,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
                id, tenant, user, request.name().trim(), request.description().trim(), "DRAFT", now, now);
        saveDraftVersion(id, tenant, user, 1, request);
        audit(tenant, user, "AGENT_CREATE", id);
        return ApiResponse.ok(detail(tenant, id));
    }

    @PutMapping("/{agentId}")
    @Transactional
    ApiResponse<AgentDetail> update(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID agentId,
            @Valid @RequestBody SaveAgentRequest request) {
        UUID tenant = tenant(jwt), user = user(jwt);
        requireManage(jwt, agentId);
        jdbc.update("UPDATE agent_asset SET name=?,description=?,status='DRAFT',updated_at=?,version=version+1 WHERE id=? AND tenant_id=?",
                request.name().trim(), request.description().trim(), OffsetDateTime.now(ZoneOffset.UTC), agentId, tenant);
        int next = nextVersion(agentId);
        saveDraftVersion(agentId, tenant, user, next, request);
        audit(tenant, user, "AGENT_UPDATE", agentId);
        return ApiResponse.ok(detail(tenant, agentId));
    }

    @PostMapping("/{agentId}/publish")
    @Transactional
    ApiResponse<AgentDetail> publish(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID agentId) {
        UUID tenant = tenant(jwt), user = user(jwt);
        requireManage(jwt, agentId);
        Integer latest = jdbc.queryForObject("SELECT MAX(version_no) FROM agent_version WHERE agent_id=? AND tenant_id=?", Integer.class, agentId, tenant);
        if (latest == null) throw new ApiException(HttpStatus.CONFLICT, "AGENT_VERSION_MISSING", "智能体还没有可发布版本");
        jdbc.update("UPDATE agent_asset SET status='PUBLISHED',current_version=?,updated_at=?,version=version+1 WHERE id=? AND tenant_id=?",
                latest, OffsetDateTime.now(ZoneOffset.UTC), agentId, tenant);
        audit(tenant, user, "AGENT_PUBLISH", agentId);
        return ApiResponse.ok(detail(tenant, agentId));
    }

    @DeleteMapping("/{agentId}")
    @Transactional
    ApiResponse<Map<String, Boolean>> archive(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID agentId) {
        requireManage(jwt, agentId);
        UUID tenant = tenant(jwt), user = user(jwt);
        jdbc.update("UPDATE agent_asset SET status='ARCHIVED',updated_at=?,version=version+1 WHERE id=? AND tenant_id=?",
                OffsetDateTime.now(ZoneOffset.UTC), agentId, tenant);
        audit(tenant, user, "AGENT_ARCHIVE", agentId);
        return ApiResponse.ok(Map.of("archived", true));
    }

    private void saveDraftVersion(UUID agent, UUID tenant, UUID user, int version, SaveAgentRequest request) {
        jdbc.update("INSERT INTO agent_version(id,tenant_id,agent_id,version_no,system_prompt,model_config_json,tool_grants_json,knowledge_bindings_json,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenant, agent, version, request.systemPrompt(), encode(request.modelConfig()),
                encode(request.toolGrants()), encode(request.knowledgeBindings()), user, OffsetDateTime.now(ZoneOffset.UTC));
    }

    private int nextVersion(UUID agent) {
        Integer value = jdbc.queryForObject("SELECT COALESCE(MAX(version_no),0)+1 FROM agent_version WHERE agent_id=?", Integer.class, agent);
        return value == null ? 1 : value;
    }

    private AgentDetail detail(UUID tenant, UUID id) {
        try {
            AgentView asset = jdbc.queryForObject("SELECT id,owner_user_id,name,description,status,current_version,builtin_key,created_at,updated_at FROM agent_asset WHERE tenant_id=? AND id=? AND status<>'ARCHIVED'",
                    (rs, row) -> view(rs), tenant, id);
            VersionView version = jdbc.queryForObject("SELECT version_no,system_prompt,model_config_json,tool_grants_json,knowledge_bindings_json,created_at FROM agent_version WHERE tenant_id=? AND agent_id=? ORDER BY version_no DESC FETCH FIRST 1 ROW ONLY",
                    (rs, row) -> new VersionView(rs.getInt("version_no"), rs.getString("system_prompt"),
                            decode(rs.getString("model_config_json")), decode(rs.getString("tool_grants_json")),
                            decode(rs.getString("knowledge_bindings_json")), rs.getObject("created_at", OffsetDateTime.class)), tenant, id);
            return new AgentDetail(asset, version);
        } catch (EmptyResultDataAccessException missing) {
            throw new ApiException(HttpStatus.NOT_FOUND, "AGENT_NOT_FOUND", "智能体不存在");
        }
    }

    private void requireManage(Jwt jwt, UUID agentId) {
        UUID tenant = tenant(jwt), user = user(jwt);
        if ("OWNER".equals(jwt.getClaimAsString("role")) || "ADMIN".equals(jwt.getClaimAsString("role"))) {
            if (jdbc.queryForObject("SELECT COUNT(*) FROM agent_asset WHERE id=? AND tenant_id=? AND status<>'ARCHIVED'", Integer.class, agentId, tenant) > 0) return;
        } else if (jdbc.queryForObject("SELECT COUNT(*) FROM agent_asset WHERE id=? AND tenant_id=? AND owner_user_id=? AND status<>'ARCHIVED'", Integer.class, agentId, tenant, user) > 0) return;
        throw new ApiException(HttpStatus.NOT_FOUND, "AGENT_NOT_FOUND", "智能体不存在或无权管理");
    }

    private AgentView view(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new AgentView(rs.getObject("id", UUID.class), rs.getObject("owner_user_id", UUID.class),
                rs.getString("name"), rs.getString("description"), rs.getString("status"),
                (Integer) rs.getObject("current_version"), rs.getString("builtin_key"),
                rs.getObject("created_at", OffsetDateTime.class),
                rs.getObject("updated_at", OffsetDateTime.class));
    }
    private String encode(Object value) { try { return json.writeValueAsString(value); } catch (JsonProcessingException e) { throw new IllegalArgumentException(e); } }
    private JsonNode decode(String value) { try { return json.readTree(value); } catch (JsonProcessingException e) { throw new IllegalStateException(e); } }
    private UUID tenant(Jwt jwt) { return UUID.fromString(jwt.getClaimAsString("tenant_id")); }
    private UUID user(Jwt jwt) { return UUID.fromString(jwt.getSubject()); }
    private void audit(UUID tenant, UUID actor, String action, UUID agent) {
        jdbc.update("INSERT INTO audit_event(id,tenant_id,actor_type,actor_id,action,resource_type,resource_id,result,occurred_at) VALUES (?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenant, "USER", actor.toString(), action, "AGENT", agent.toString(), "SUCCESS", OffsetDateTime.now(ZoneOffset.UTC));
    }

    public record SaveAgentRequest(@NotBlank @Size(max=120) String name, @NotNull @Size(max=500) String description,
            @NotBlank @Size(max=20000) String systemPrompt, @NotNull Map<String,Object> modelConfig,
            @NotNull List<@Size(max=120) String> toolGrants, @NotNull List<@Size(max=160) String> knowledgeBindings) {}
    /**
     * 智能体视图。
     *
     * <p>{@code builtinKey} 是**内置智能体**的稳定标识（general/docs/writer/review/minutes），
     * 用户自建的智能体为 null。桌面端靠它把本机的 {@code general} 解析成服务端的 UUID ——
     * 这是「团队定义在服务端、成员引用也在服务端」能成立的关键：
     * 没有它，桌面端拿到的一串 UUID 无法与界面上的 5 个内置智能体对上号。
     */
    public record AgentView(UUID id, UUID ownerUserId, String name, String description, String status,
            Integer currentVersion, String builtinKey, OffsetDateTime createdAt, OffsetDateTime updatedAt) {}
    public record VersionView(int version, String systemPrompt, JsonNode modelConfig, JsonNode toolGrants,
            JsonNode knowledgeBindings, OffsetDateTime createdAt) {}
    public record AgentDetail(AgentView agent, VersionView latestVersion) {}
}
