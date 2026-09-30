package com.fenghou.platform.team;

import com.fenghou.platform.common.ApiException;
import com.fenghou.platform.common.ApiResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashSet;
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

/**
 * 团队定义（联合会话）· 平台权威。
 *
 * 与桌面端 {@code app/teams.cjs} 是**同一套规则的两处实现**，数值刻意保持一致：
 * 成员 2–8 人、预算强制落在 4000–400000、汇总策略 chair/none、成员去重。
 * 桌面端的团队定义下一步改为从本接口同步，届时那一份变成缓存。
 *
 * 🔴 三条边界（与桌面端同源，不许在这里放松）
 *
 *   1. **这里只存配置，不执行任何东西。** 没有模型调用、没有工具授权字段、
 *      没有「自动放行工具」这种字段 —— 团队定义里出现任何能直接放大权限的
 *      字段，都等于给审批门开了侧门。
 *   2. **预算是必填且有区间的。** 缺失给默认值，越界**收敛**而不是报错
 *      （存配置不该因为一个数字崩掉），但永远不存在「不设上限」。
 *      V14 的表结构里还加了 CHECK 兜底：即便将来某条代码路径漏了收敛，
 *      越界值也写不进去。
 *   3. **成员必须解析到本租户真实存在的智能体**，解析不到就**如实点名**
 *      并整体拒绝 —— 悄悄少跑一个成员、而用户以为 8 个都看过，比直接报错更糟。
 */
@RestController
@RequestMapping("/api/v1/teams")
public class TeamController {
    /** 与桌面端 teams.cjs 保持一致：太少不叫联合，太多成本与可读性都崩。 */
    static final int MIN_MEMBERS = 2;
    static final int MAX_MEMBERS = 8;
    static final int MIN_BUDGET = 4000;
    static final int MAX_BUDGET = 400000;
    static final int DEFAULT_BUDGET = 60000;
    static final List<String> SUMMARY_STRATEGIES = List.of("chair", "none");

    private static final String COLUMNS =
            "id,owner_user_id,name,description,summary_strategy,token_budget,status,created_at,updated_at";

    private final JdbcTemplate jdbc;

    public TeamController(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    @GetMapping
    ApiResponse<List<TeamView>> list(@AuthenticationPrincipal Jwt jwt) {
        UUID tenant = tenant(jwt);
        return ApiResponse.ok(jdbc.query("SELECT " + COLUMNS + " FROM team_definition WHERE tenant_id=? AND status<>'ARCHIVED' ORDER BY updated_at DESC",
                (rs, row) -> view(rs, membersOf(tenant, rs.getObject("id", UUID.class))), tenant));
    }

    @GetMapping("/{teamId}")
    ApiResponse<TeamView> get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID teamId) {
        return ApiResponse.ok(detail(tenant(jwt), teamId));
    }

    @PostMapping
    @Transactional
    ApiResponse<TeamView> create(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody SaveTeamRequest request) {
        UUID id = UUID.randomUUID(), tenant = tenant(jwt), user = user(jwt);
        List<MemberInput> members = resolveMembers(tenant, request.members());
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        jdbc.update("INSERT INTO team_definition(id,tenant_id,owner_user_id,name,description,summary_strategy,token_budget,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                id, tenant, user, request.name().trim(), text(request.description()),
                strategy(request.strategy()), clampBudget(request.tokenBudget()), "ACTIVE", now, now);
        insertMembers(tenant, id, members);
        audit(tenant, user, "TEAM_CREATE", id);
        return ApiResponse.ok(detail(tenant, id));
    }

    @PutMapping("/{teamId}")
    @Transactional
    ApiResponse<TeamView> update(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID teamId,
            @Valid @RequestBody SaveTeamRequest request) {
        UUID tenant = tenant(jwt), user = user(jwt);
        requireManage(jwt, teamId);
        // 先解析成员再改主表：成员解析失败时整笔回滚，不会留下
        // 「名字改了但成员还是旧的」这种半截状态。
        List<MemberInput> members = resolveMembers(tenant, request.members());
        jdbc.update("UPDATE team_definition SET name=?,description=?,summary_strategy=?,token_budget=?,updated_at=?,version=version+1 WHERE id=? AND tenant_id=?",
                request.name().trim(), text(request.description()), strategy(request.strategy()),
                clampBudget(request.tokenBudget()), OffsetDateTime.now(ZoneOffset.UTC), teamId, tenant);
        // 🔴 替换而不是追加：成员是「这一版团队的构成」，不是流水账。
        jdbc.update("DELETE FROM team_member WHERE team_id=? AND tenant_id=?", teamId, tenant);
        insertMembers(tenant, teamId, members);
        audit(tenant, user, "TEAM_UPDATE", teamId);
        return ApiResponse.ok(detail(tenant, teamId));
    }

    @DeleteMapping("/{teamId}")
    @Transactional
    ApiResponse<Map<String, Boolean>> archive(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID teamId) {
        UUID tenant = tenant(jwt), user = user(jwt);
        requireManage(jwt, teamId);
        jdbc.update("UPDATE team_definition SET status='ARCHIVED',updated_at=?,version=version+1 WHERE id=? AND tenant_id=?",
                OffsetDateTime.now(ZoneOffset.UTC), teamId, tenant);
        audit(tenant, user, "TEAM_ARCHIVE", teamId);
        return ApiResponse.ok(Map.of("archived", true));
    }

    /**
     * 收敛成员：去重（保序）→ 数量校验 → 解析到真实智能体。
     *
     * <p>成员标识接受**两种形态**：
     * <ul>
     *   <li>智能体的 UUID（服务端主键，自建智能体与内置智能体都用它）；</li>
     *   <li>内置标识字符串（{@code general} / {@code docs} / {@code writer} /
     *       {@code review} / {@code minutes}）—— 桌面端界面用的是这套短 id，
     *       让服务端自己解析，比让桌面端先查一遍映射再传 UUID 更不容易失配。</li>
     * </ul>
     *
     * ⚠️ **解析不到的成员整体拒绝，不做静默剔除。** 这是刻意的：
     * 剔除后跑起来的团队和用户以为的团队不是同一支，而用户拿到的是
     * 一份看起来很正常的汇总结论 —— 错得无声无息。
     */
    private List<MemberInput> resolveMembers(UUID tenant, List<String> requested) {
        // 去重必须在**解析之后**做：`general` 与它对应的 UUID 是同一个智能体，
        // 只在字符串层面去重会漏掉这种「同一人两种写法」，让同一个智能体占两个名额。
        LinkedHashSet<UUID> unique = new LinkedHashSet<>();
        List<String> missing = new ArrayList<>();
        for (String raw : requested) {
            String token = raw == null ? "" : raw.trim();
            if (token.isEmpty()) continue;
            UUID agentId = resolveOne(tenant, token);
            if (agentId == null) { missing.add(token); continue; }
            unique.add(agentId);
        }
        if (!missing.isEmpty()) {
            throw new ApiException(HttpStatus.CONFLICT, "TEAM_MEMBER_UNRESOLVED",
                    "这些成员在本租户下不存在或已归档：" + String.join(", ", missing));
        }
        if (unique.size() < MIN_MEMBERS) {
            throw new ApiException(HttpStatus.CONFLICT, "TEAM_MEMBERS_TOO_FEW",
                    "联合会话至少需要 " + MIN_MEMBERS + " 名成员（去重后只有 " + unique.size() + " 名）");
        }
        if (unique.size() > MAX_MEMBERS) {
            throw new ApiException(HttpStatus.CONFLICT, "TEAM_MEMBERS_TOO_MANY",
                    "联合会话最多 " + MAX_MEMBERS + " 名成员（去重后有 " + unique.size() + " 名）");
        }
        List<MemberInput> members = new ArrayList<>();
        int position = 0;
        for (UUID agentId : unique) members.add(new MemberInput(agentId, position++));
        return members;
    }

    /**
     * 把一个成员标识解析成租户内的智能体 UUID；解析不到返回 null。
     *
     * <p>先按 UUID 试、再按内置 key 试。**顺序不能反** —— 内置 key 是短字符串，
     * 永远不可能被解析成合法 UUID，但一个形如 UUID 的字符串若恰好也是某个 key，
     * 按 UUID 优先才符合直觉（调用方给了 UUID 就意味着它指的是那个 id）。
     */
    private UUID resolveOne(UUID tenant, String token) {
        UUID asUuid = null;
        try { asUuid = UUID.fromString(token); } catch (IllegalArgumentException notUuid) { asUuid = null; }
        if (asUuid != null) {
            Integer hit = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM agent_asset WHERE id=? AND tenant_id=? AND status<>'ARCHIVED'",
                    Integer.class, asUuid, tenant);
            return hit != null && hit > 0 ? asUuid : null;
        }
        List<UUID> byKey = jdbc.query(
                "SELECT id FROM agent_asset WHERE tenant_id=? AND builtin_key=? AND status<>'ARCHIVED'",
                (rs, row) -> rs.getObject("id", UUID.class), tenant, token);
        return byKey.isEmpty() ? null : byKey.get(0);
    }

    private void insertMembers(UUID tenant, UUID teamId, List<MemberInput> members) {
        for (MemberInput member : members) {
            jdbc.update("INSERT INTO team_member(id,tenant_id,team_id,agent_id,position) VALUES (?,?,?,?,?)",
                    UUID.randomUUID(), tenant, teamId, member.agentId(), member.position());
        }
    }

    private List<MemberView> membersOf(UUID tenant, UUID teamId) {
        // builtin_key 一并带出来：桌面端要拿它把服务端 UUID 映射回界面上的内置智能体
        // （general/docs/…）。没有它，界面上只能显示一串 UUID。
        return jdbc.query("SELECT m.agent_id,a.name,a.builtin_key,m.position FROM team_member m JOIN agent_asset a ON a.id=m.agent_id WHERE m.tenant_id=? AND m.team_id=? ORDER BY m.position",
                (rs, row) -> new MemberView(rs.getObject("agent_id", UUID.class), rs.getString("name"),
                        rs.getString("builtin_key"), rs.getInt("position")), tenant, teamId);
    }

    private TeamView detail(UUID tenant, UUID id) {
        try {
            return jdbc.queryForObject("SELECT " + COLUMNS + " FROM team_definition WHERE tenant_id=? AND id=? AND status<>'ARCHIVED'",
                    (rs, row) -> view(rs, membersOf(tenant, id)), tenant, id);
        } catch (EmptyResultDataAccessException missing) {
            throw new ApiException(HttpStatus.NOT_FOUND, "TEAM_NOT_FOUND", "团队不存在");
        }
    }

    private void requireManage(Jwt jwt, UUID teamId) {
        UUID tenant = tenant(jwt), user = user(jwt);
        if ("OWNER".equals(jwt.getClaimAsString("role")) || "ADMIN".equals(jwt.getClaimAsString("role"))) {
            if (jdbc.queryForObject("SELECT COUNT(*) FROM team_definition WHERE id=? AND tenant_id=? AND status<>'ARCHIVED'", Integer.class, teamId, tenant) > 0) return;
        } else if (jdbc.queryForObject("SELECT COUNT(*) FROM team_definition WHERE id=? AND tenant_id=? AND owner_user_id=? AND status<>'ARCHIVED'", Integer.class, teamId, tenant, user) > 0) return;
        throw new ApiException(HttpStatus.NOT_FOUND, "TEAM_NOT_FOUND", "团队不存在或无权管理");
    }

    private static String strategy(String raw) {
        String value = raw == null ? "" : raw.trim();
        return SUMMARY_STRATEGIES.contains(value) ? value : "chair";
    }

    /** 越界**收敛**而不是报错；缺失给默认值。永远不存在「不设上限」。 */
    private static int clampBudget(Integer raw) {
        if (raw == null) return DEFAULT_BUDGET;
        return Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, raw));
    }

    private static String text(String raw) { return raw == null ? "" : raw.trim(); }

    private TeamView view(java.sql.ResultSet rs, List<MemberView> members) throws java.sql.SQLException {
        return new TeamView(rs.getObject("id", UUID.class), rs.getObject("owner_user_id", UUID.class),
                rs.getString("name"), rs.getString("description"), rs.getString("summary_strategy"),
                rs.getInt("token_budget"), rs.getString("status"), members,
                rs.getObject("created_at", OffsetDateTime.class), rs.getObject("updated_at", OffsetDateTime.class));
    }

    private UUID tenant(Jwt jwt) { return UUID.fromString(jwt.getClaimAsString("tenant_id")); }
    private UUID user(Jwt jwt) { return UUID.fromString(jwt.getSubject()); }
    private void audit(UUID tenant, UUID actor, String action, UUID team) {
        jdbc.update("INSERT INTO audit_event(id,tenant_id,actor_type,actor_id,action,resource_type,resource_id,result,occurred_at) VALUES (?,?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenant, "USER", actor.toString(), action, "TEAM", team.toString(), "SUCCESS", OffsetDateTime.now(ZoneOffset.UTC));
    }

    private record MemberInput(UUID agentId, int position) {}

    /**
     * 成员标识是**字符串**而不是 UUID：内置智能体允许用短 key（{@code general} 等）引用，
     * 桌面端界面正是用这套 id。长度上限按 UUID（36）留足余量即可，
     * 真正的合法性由 {@link #resolveMembers} 解析时判定 ——
     * 在参数校验层做「是不是 UUID」的格式检查会把内置 key 一并挡掉。
     */
    public record SaveTeamRequest(@NotBlank @Size(max = 40) String name, @Size(max = 200) String description,
            @Size(max = 16) String strategy, Integer tokenBudget,
            @NotNull @Size(min = 1, max = 16) List<@NotBlank @Size(max = 40) String> members) {}
    public record MemberView(UUID agentId, String agentName, String builtinKey, int position) {}
    public record TeamView(UUID id, UUID ownerUserId, String name, String description, String strategy,
            int tokenBudget, String status, List<MemberView> members, OffsetDateTime createdAt, OffsetDateTime updatedAt) {}
}
