package com.fenghou.platform.agent;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.test.web.servlet.result.MockMvcResultMatchers;

/**
 * 内置智能体上收服务端（V15 那条缝的补丁）。
 *
 * <p>这组断言守的是「团队定义上收服务端」能真正落地的前提 ——
 * 没有它们，`team_member.agent_id` 那个外键就没有可指向的对象，
 * 一同步团队就会被 TEAM_MEMBER_UNRESOLVED 整体拒掉。
 *
 * <p>⚠️ 特别注意「新租户也拿得到」这条：迁移只在服务端首次升级时跑一次，
 * 用它播种会让**注册得比升级晚**的用户一个内置智能体都没有。
 * 这条用例必须失败在「播种挂在建租户动作上」这件事上，而不是迁移上。
 */
@SpringBootTest
@AutoConfigureMockMvc
class BuiltinAgentSeederTest {
    @Autowired MockMvc mockMvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired BuiltinAgentSeeder seeder;

    /** 新注册的租户必须**开箱**就拿到全部内置智能体，且都处于可用状态。 */
    @Test
    void newTenantGetsAllBuiltinsReadyToUse() throws Exception {
        Tenant tenant = register("builtin-new");
        assertEquals(BuiltinAgentSeeder.BUILTINS.size(), countBuiltins(tenant.tenantId()),
                "新租户应拿到全部内置智能体");

        // 每个内置智能体都必须是 PUBLISHED + 有 v1 版本 ——
        // 少了版本行，智能体一被点开或用于团队就会 500，是个半成品。
        List<String> keys = jdbc.queryForList(
                "SELECT builtin_key FROM agent_asset WHERE tenant_id=? ORDER BY builtin_key", String.class, tenant.tenantId());
        assertEquals(List.of("docs", "general", "minutes", "review", "writer"), keys);
        for (String key : keys) {
            assertEquals(1, jdbc.queryForObject(
                    "SELECT COUNT(*) FROM agent_version v JOIN agent_asset a ON a.id=v.agent_id WHERE a.tenant_id=? AND a.builtin_key=? AND v.version_no=1",
                    Integer.class, tenant.tenantId(), key), "内置智能体 " + key + " 必须有 v1 版本");
        }
        // current_version 与版本行对得上：对不上就是「读得到 id 取不到配置」。
        assertEquals(0, jdbc.queryForObject(
                "SELECT COUNT(*) FROM agent_asset a WHERE a.tenant_id=? AND a.builtin_key IS NOT NULL AND a.current_version<>1",
                Integer.class, tenant.tenantId()), "current_version 必须指向真实存在的版本");
    }

    /**
     * 🔴 「不预置工具授权」是治理红线，不是风格问题。
     * 内置智能体是人格起点，若它们自带 tool_grants，等于绕过了工具授权门 ——
     * 用户会以为「这个智能体本来就能写文件」，而他从没批准过。
     */
    @Test
    void builtinsCarryNoToolGrants() throws Exception {
        Tenant tenant = register("builtin-grants");
        List<String> grants = jdbc.queryForList(
                "SELECT v.tool_grants_json FROM agent_version v JOIN agent_asset a ON a.id=v.agent_id WHERE a.tenant_id=? AND a.builtin_key IS NOT NULL",
                String.class, tenant.tenantId());
        assertEquals(BuiltinAgentSeeder.BUILTINS.size(), grants.size());
        for (String raw : grants) {
            assertEquals("[]", raw.trim(), "内置智能体不许预置任何工具授权，实测拿到：" + raw);
        }
    }

    /**
     * 幂等：重复播种不产生第二份。
     *
     * <p>这不是洁癖 —— 同一租户下两个 key 都是 general 时，团队同步会
     * 「解析到两个都叫 general 的智能体」，选哪个都是错的。
     */
    @Test
    void seedingTwiceDoesNotDuplicate() throws Exception {
        Tenant tenant = register("builtin-idempotent");
        int before = countBuiltins(tenant.tenantId());
        assertEquals(0, seeder.seed(tenant.tenantId(), tenant.userId()), "第二次播种不该新建任何东西");
        assertEquals(before, countBuiltins(tenant.tenantId()), "重复播种后数量必须不变");
    }

    /** 表结构兜底：同一个租户内不许有两个同名内置 key（即便绕过播种器直接写 SQL）。 */
    @Test
    void tableRefusesDuplicateBuiltinKeyWithinTenant() throws Exception {
        Tenant tenant = register("builtin-dup");
        UUID existing = jdbc.queryForObject(
                "SELECT id FROM agent_asset WHERE tenant_id=? AND builtin_key='general'", UUID.class, tenant.tenantId());
        assertNotNull(existing);
        assertThrows(DataIntegrityViolationException.class, () -> jdbc.update(
                "INSERT INTO agent_asset(id,tenant_id,owner_user_id,name,description,status,current_version,builtin_key,created_at,updated_at) VALUES (?,?,?,?,?,'PUBLISHED',1,'general',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                UUID.randomUUID(), tenant.tenantId(), tenant.userId(), "冒牌通用助理", ""),
                "同一租户内 builtin_key 必须唯一 —— 否则团队同步会解析到两个 general");
    }

    /**
     * 🔴 用户自建的智能体不受这个唯一索引影响：它们的 builtin_key 是 NULL，
     * 而 SQL 标准里唯一约束中的多个 NULL **互不冲突**。
     * 这条如果不成立，用户建第二个智能体就会失败 —— 那是灾难性的。
     */
    @Test
    void userCreatedAgentsAreNotBlockedByNullKeys() throws Exception {
        Tenant tenant = register("builtin-user-owned");
        for (int i = 0; i < 3; i++) {
            mockMvc.perform(MockMvcRequestBuilders.post("/api/v1/agents").header("Authorization", "Bearer " + tenant.token())
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"name\":\"自建" + i + "\",\"description\":\"\",\"systemPrompt\":\"你是助手\",\"modelConfig\":{},\"toolGrants\":[],\"knowledgeBindings\":[]}"))
                    .andExpect(MockMvcResultMatchers.status().isOk());
        }
        assertEquals(3, jdbc.queryForObject(
                "SELECT COUNT(*) FROM agent_asset WHERE tenant_id=? AND builtin_key IS NULL", Integer.class, tenant.tenantId()),
                "多个 builtin_key 为 NULL 的自建智能体必须能共存");
    }

    /** 内置智能体在租户之间**不共享**：A 租户的 general 与 B 租户的 general 是两个 id。 */
    @Test
    void builtinsArePerTenantNotShared() throws Exception {
        Tenant first = register("builtin-tenant-a");
        Tenant second = register("builtin-tenant-b");
        UUID firstGeneral = jdbc.queryForObject(
                "SELECT id FROM agent_asset WHERE tenant_id=? AND builtin_key='general'", UUID.class, first.tenantId());
        UUID secondGeneral = jdbc.queryForObject(
                "SELECT id FROM agent_asset WHERE tenant_id=? AND builtin_key='general'", UUID.class, second.tenantId());
        assertNotNull(firstGeneral);
        assertNotNull(secondGeneral);
        assertTrue(!firstGeneral.equals(secondGeneral), "内置智能体不得跨租户共享同一个 id（租户隔离）");
    }

    /**
     * 团队的成员引用现在真能指向内置智能体了 —— 这正是 V15 要补的那条缝。
     *
     * <p>用 builtin_key 查出服务端 UUID，再拿它建团队：以前这一步必然
     * TEAM_MEMBER_UNRESOLVED，因为内置智能体在服务端根本不存在。
     */
    @Test
    void teamCanReferenceBuiltinAgents() throws Exception {
        Tenant tenant = register("builtin-team");
        String general = builtinId(tenant.tenantId(), "general");
        String docs = builtinId(tenant.tenantId(), "docs");

        mockMvc.perform(MockMvcRequestBuilders.post("/api/v1/teams").header("Authorization", "Bearer " + tenant.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"内置团队\",\"description\":\"用内置智能体组队\",\"members\":[\"" + general + "\",\"" + docs + "\"]}"))
                .andExpect(MockMvcResultMatchers.status().isOk())
                .andExpect(MockMvcResultMatchers.jsonPath("$.data.members.length()").value(2))
                .andExpect(MockMvcResultMatchers.jsonPath("$.data.members[0].agentName").value("通用助理"))
                .andExpect(MockMvcResultMatchers.jsonPath("$.data.members[1].agentName").value("资料助手"));
    }

    private int countBuiltins(UUID tenantId) {
        Integer n = jdbc.queryForObject("SELECT COUNT(*) FROM agent_asset WHERE tenant_id=? AND builtin_key IS NOT NULL",
                Integer.class, tenantId);
        return n == null ? 0 : n;
    }

    private String builtinId(UUID tenantId, String key) {
        return jdbc.queryForObject("SELECT id FROM agent_asset WHERE tenant_id=? AND builtin_key=?", UUID.class, tenantId, key).toString();
    }

    private Tenant register(String username) throws Exception {
        String body = mockMvc.perform(MockMvcRequestBuilders.post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "-" + UUID.randomUUID().toString().substring(0, 8)
                                + "\",\"password\":\"correct-horse-42\",\"displayName\":\"Builtin Owner\",\"tenantName\":\"Builtin Space\"}"))
                .andExpect(MockMvcResultMatchers.status().isOk()).andReturn().getResponse().getContentAsString();
        JsonNode data = json.readTree(body).get("data");
        return new Tenant(data.get("accessToken").asText(),
                UUID.fromString(data.get("user").get("id").asText()),
                // 租户在响应的 tenant 节点下（AuthResult 结构：user 只有 id/username/displayName）
                UUID.fromString(data.get("tenant").get("id").asText()));
    }

    private record Tenant(String token, UUID userId, UUID tenantId) {}
}
