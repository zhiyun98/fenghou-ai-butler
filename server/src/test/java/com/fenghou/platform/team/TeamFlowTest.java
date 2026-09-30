package com.fenghou.platform.team;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/**
 * 团队定义（联合会话）的平台权威。
 *
 * 这组断言守的是**桌面端已经定下的那几条治理规矩在服务端同样成立** ——
 * 否则团队定义一旦上收，规则反而在权威这一侧松掉：
 * 单人团队、解析不到的成员、不设上限的预算、跨租户引用，任何一条漏了，
 * 老板看到的就是一份「看起来很正常的汇总结论」。
 */
@SpringBootTest
@AutoConfigureMockMvc
class TeamFlowTest {
    @Autowired MockMvc mockMvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;

    @Test
    void createsTeamWithOrderedMembersAndClampsBudget() throws Exception {
        String token = register("team-owner");
        String a1 = agent(token, "法务助手");
        String a2 = agent(token, "财务助手");
        String a3 = agent(token, "纪要助手");

        // 顺序是语义的一部分：传 [a2, a1] 就应该按 [a2, a1] 存回来
        String body = mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"合同会诊\",\"description\":\"法务+财务\",\"members\":[\"" + a2 + "\",\"" + a1 + "\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("ACTIVE"))
                .andExpect(jsonPath("$.data.members.length()").value(2))
                .andExpect(jsonPath("$.data.members[0].agentId").value(a2))
                .andExpect(jsonPath("$.data.members[0].agentName").value("财务助手"))
                .andExpect(jsonPath("$.data.members[0].position").value(0))
                .andExpect(jsonPath("$.data.members[1].agentId").value(a1))
                // 不传预算 ⇒ 默认值；不传策略 ⇒ chair。两者都**永远有值**。
                .andExpect(jsonPath("$.data.tokenBudget").value(TeamController.DEFAULT_BUDGET))
                .andExpect(jsonPath("$.data.strategy").value("chair"))
                .andReturn().getResponse().getContentAsString();
        String teamId = json.readTree(body).path("data").path("id").asText();

        // 越界预算**收敛**而不是报错 —— 但永远不存在「不设上限」
        mockMvc.perform(put("/api/v1/teams/" + teamId).header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"合同会诊\",\"description\":\"法务+财务\",\"strategy\":\"chair\",\"tokenBudget\":0,\"members\":[\"" + a1 + "\",\"" + a2 + "\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.tokenBudget").value(TeamController.MIN_BUDGET));
        mockMvc.perform(put("/api/v1/teams/" + teamId).header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"合同会诊\",\"description\":\"法务+财务\",\"strategy\":\"不存在的策略\",\"tokenBudget\":999999999,\"members\":[\"" + a1 + "\",\"" + a2 + "\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.tokenBudget").value(TeamController.MAX_BUDGET))
                .andExpect(jsonPath("$.data.strategy").value("chair"));

        // 更新是**替换**成员集合，不是追加：a1/a2 换掉 a1/a3 之后 a2 必须消失
        mockMvc.perform(put("/api/v1/teams/" + teamId).header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"合同会诊 v2\",\"description\":\"法务+纪要\",\"members\":[\"" + a1 + "\",\"" + a3 + "\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.name").value("合同会诊 v2"))
                .andExpect(jsonPath("$.data.members.length()").value(2))
                .andExpect(jsonPath("$.data.members[0].agentId").value(a1))
                .andExpect(jsonPath("$.data.members[1].agentId").value(a3));

        // 重复成员去重：同一个 agent 传两次 + 另一个 ⇒ 剩 2 名，不报错
        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"去重团队\",\"description\":\"\",\"members\":[\"" + a1 + "\",\"" + a1 + "\",\"" + a2 + "\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.members.length()").value(2));

        mockMvc.perform(get("/api/v1/teams").header("Authorization", bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2));
    }

    @Test
    void rejectsSingleMemberTeam() throws Exception {
        String token = register("team-single");
        String a1 = agent(token, "唯一成员");
        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"独角戏\",\"description\":\"\",\"members\":[\"" + a1 + "\"]}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("TEAM_MEMBERS_TOO_FEW"));

        // 🔴 去重之后不足 2 名，同样是「单人团队」—— 不能因为传了两个而放行
        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"重复的自己\",\"description\":\"\",\"members\":[\"" + a1 + "\",\"" + a1 + "\"]}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("TEAM_MEMBERS_TOO_FEW"));
    }

    @Test
    void rejectsUnresolvedMemberAndLeavesNoHalfTeamBehind() throws Exception {
        String token = register("team-unresolved");
        String a1 = agent(token, "能解析的成员");
        String ghost = UUID.randomUUID().toString();

        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"半截团队\",\"description\":\"\",\"members\":[\"" + a1 + "\",\"" + ghost + "\"]}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("TEAM_MEMBER_UNRESOLVED"))
                // 如实**点名**是谁：只报「有成员无效」等于让人自己一个个对
                .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString(ghost)));

        // 整体拒绝 ⇒ 不能留下一支只有 1 名成员的残队
        mockMvc.perform(get("/api/v1/teams").header("Authorization", bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(0));
    }

    @Test
    void refusesToBorrowAnotherTenantsAgent() throws Exception {
        String mine = register("team-mine");
        String theirs = register("team-theirs");
        String myAgent = agent(mine, "我的助手");
        String theirAgent = agent(theirs, "别人的助手");

        // 引用别人的智能体 = 把别人的成员拉进我的团队。必须拒，且要说清是哪个 id。
        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(mine))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"越界团队\",\"description\":\"\",\"members\":[\"" + myAgent + "\",\"" + theirAgent + "\"]}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("TEAM_MEMBER_UNRESOLVED"))
                .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString(theirAgent)));
    }

    @Test
    void enforcesTenantBoundaryAndArchivesInsteadOfDeleting() throws Exception {
        String owner = register("team-boundary");
        String outsider = register("team-outsider");
        String a1 = agent(owner, "甲");
        String a2 = agent(owner, "乙");
        String body = mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(owner))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"隔离检查\",\"description\":\"\",\"members\":[\"" + a1 + "\",\"" + a2 + "\"]}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String teamId = json.readTree(body).path("data").path("id").asText();

        mockMvc.perform(get("/api/v1/teams/" + teamId).header("Authorization", bearer(outsider)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("TEAM_NOT_FOUND"));
        mockMvc.perform(get("/api/v1/teams").header("Authorization", bearer(outsider)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(0));

        // 归档而不是物理删除：留痕与引用关系不能被一次 DELETE 抹掉
        mockMvc.perform(delete("/api/v1/teams/" + teamId).header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.archived").value(true));
        mockMvc.perform(get("/api/v1/teams/" + teamId).header("Authorization", bearer(owner)))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/v1/teams").header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(0));
        assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM team_definition WHERE id=? AND status='ARCHIVED'",
                Integer.class, UUID.fromString(teamId)), "归档应该是改状态，不是删行");

        // 建 + 归档两条审计事件（这条用例没走更新）。只数条数会放过「动作记错」，
        // 所以直接对 action 集合下断言。
        assertEquals(java.util.List.of("TEAM_ARCHIVE", "TEAM_CREATE"), jdbc.queryForList(
                "SELECT action FROM audit_event WHERE resource_type='TEAM' AND resource_id=? ORDER BY action",
                String.class, teamId), "建/归档都应留下审计事件，且动作名要对得上");
    }

    @Test
    void rejectsOverlongNameAtValidationLayer() throws Exception {
        String token = register("team-name");
        String a1 = agent(token, "甲");
        String a2 = agent(token, "乙");
        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + "长".repeat(41) + "\",\"description\":\"\",\"members\":[\"" + a1 + "\",\"" + a2 + "\"]}"))
                .andExpect(status().is4xxClientError());
    }

    /**
     * 🔴 第二道闸：即便将来某条代码路径漏了收敛，越界预算也写不进库。
     * 直接绕过控制器写 SQL —— 这正是「结构红线」和「校验层约定」的区别。
     */
    @Test
    void tableRefusesUnboundedBudgetEvenWithoutController() {
        UUID tenantId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();
        UUID teamId = UUID.randomUUID();
        jdbc.update("INSERT INTO tenant(id,name,status,created_at,updated_at) VALUES (?,?,'ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                tenantId, "结构闸门租户");
        // platform_user 上没有 tenant_id / role（角色在 tenant_member 上），
        // 所以这里只插最小的一行 —— 这个测试只关心 CHECK 约束有没有生效。
        jdbc.update("INSERT INTO platform_user(id,username,password_hash,display_name,status,created_at,updated_at) VALUES (?,?,?,?,'ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                userId, "budget-" + teamId.toString().substring(0, 8), "x", "闸门");
        assertThrows(DataIntegrityViolationException.class, () -> jdbc.update(
                "INSERT INTO team_definition(id,tenant_id,owner_user_id,name,description,summary_strategy,token_budget,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
                teamId, tenantId, userId, "不设上限", "", "chair", 99999999, "ACTIVE"),
                "token_budget 越界必须被表结构拦住 —— 否则「不设上限」在库里是合法的");
    }

    /**
     * 🔴 桌面端界面用的是内置标识（general/docs/…）而不是 UUID ——
     * 服务端必须直接认这套短 id，否则「团队定义上收服务端」在真实链路里走不通
     * （桌面端要么先查一遍映射、要么团队建不起来）。
     */
    @Test
    void acceptsBuiltinKeysAsMemberReferences() throws Exception {
        String token = register("team-builtin-keys");

        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"内置组队\",\"description\":\"用短 id 引用\",\"members\":[\"general\",\"docs\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.members.length()").value(2))
                .andExpect(jsonPath("$.data.members[0].agentName").value("通用助理"))
                .andExpect(jsonPath("$.data.members[0].builtinKey").value("general"))
                .andExpect(jsonPath("$.data.members[1].agentName").value("资料助手"))
                .andExpect(jsonPath("$.data.members[1].builtinKey").value("docs"));
    }

    /**
     * 🔴 「同一个人两种写法」必须只占一个名额。
     *
     * <p>只在字符串层面去重会漏掉这种情形：`general` 与它对应的 UUID
     * 是同一个智能体，但字面量不同。漏掉的话，用户传 `[general, <general的UUID>]`
     * 会得到一个「两名成员」的团队 —— 实际是同一个智能体说两遍，
     * 白花钱、还挤掉了本该在场的第二个人。这条正是把去重放在**解析之后**的理由。
     */
    @Test
    void deduplicatesBuiltinKeyAndItsUuidAsTheSameAgent() throws Exception {
        String token = register("team-builtin-mix");
        String generalUuid = builtinUuid(token, "general");
        String docs = builtinUuid(token, "docs");

        // general 的短 id + general 的 UUID ⇒ 去重后只剩 1 名 ⇒ 单人团队，该拒
        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"同一人\",\"description\":\"\",\"members\":[\"general\",\"" + generalUuid + "\"]}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("TEAM_MEMBERS_TOO_FEW"));

        // 加上真正不同的第二个成员之后，应该刚好 2 名（而不是 3 名）
        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"两人\",\"description\":\"\",\"members\":[\"general\",\"" + generalUuid + "\",\"" + docs + "\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.members.length()").value(2));
    }

    /** 内置短 id 与自建 UUID 可以混用 —— 真实场景里用户就是混着组的队。 */
    @Test
    void mixesBuiltinKeysWithOwnAgents() throws Exception {
        String token = register("team-builtin-mixed");
        String mine = agent(token, "我的法务");

        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"混合团队\",\"description\":\"\",\"members\":[\"general\",\"" + mine + "\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.members.length()").value(2))
                // 自建智能体没有内置标识 ⇒ builtinKey 必须为 null，不能编一个出来
                .andExpect(jsonPath("$.data.members[1].builtinKey").doesNotExist());
    }

    /** 不存在的内置 key 要如实点名拒绝，而不是当成 UUID 解析失败悄悄跳过。 */
    @Test
    void rejectsUnknownBuiltinKeyByName() throws Exception {
        String token = register("team-builtin-bad");
        mockMvc.perform(post("/api/v1/teams").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"坏引用\",\"description\":\"\",\"members\":[\"general\",\"no-such-builtin\"]}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("TEAM_MEMBER_UNRESOLVED"))
                .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString("no-such-builtin")));
    }

    private String builtinUuid(String token, String key) throws Exception {
        String body = mockMvc.perform(get("/api/v1/agents").header("Authorization", bearer(token)))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        for (JsonNode node : json.readTree(body).path("data")) {
            if (key.equals(node.path("builtinKey").asText(null))) return node.path("id").asText();
        }
        throw new IllegalStateException("没找到内置智能体：" + key);
    }

    private String agent(String token, String name) throws Exception {
        String body = mockMvc.perform(post("/api/v1/agents").header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"description\":\"团队测试\",\"systemPrompt\":\"你是助手\",\"modelConfig\":{\"model\":\"test\"},\"toolGrants\":[],\"knowledgeBindings\":[]}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        return json.readTree(body).path("data").path("agent").path("id").asText();
    }

    private String register(String username) throws Exception {
        String body = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "-" + UUID.randomUUID().toString().substring(0, 8)
                                + "\",\"password\":\"correct-horse-42\",\"displayName\":\"Team Owner\",\"tenantName\":\"Team Space\"}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        JsonNode data = json.readTree(body).get("data");
        return data.get("accessToken").asText();
    }

    private static String bearer(String token) { return "Bearer " + token; }
}
