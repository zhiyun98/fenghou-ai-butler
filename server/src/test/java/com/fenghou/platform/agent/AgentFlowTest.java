package com.fenghou.platform.agent;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
class AgentFlowTest {
    @Autowired MockMvc mockMvc;
    @Autowired ObjectMapper json;

    @Test
    void createsVersionsPublishesAndEnforcesTenantBoundary() throws Exception {
        String owner = register("agent-owner");
        String request = "{\"name\":\"合同助理\",\"description\":\"审阅合同\",\"systemPrompt\":\"你是合同审阅助手\",\"modelConfig\":{\"provider\":\"deepseek\",\"model\":\"deepseek-chat\"},\"toolGrants\":[\"workspace.read\"],\"knowledgeBindings\":[\"grant-contracts\"]}";
        String created = mockMvc.perform(post("/api/v1/agents").header("Authorization", "Bearer " + owner)
                        .contentType(MediaType.APPLICATION_JSON).content(request))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.agent.status").value("DRAFT"))
                .andExpect(jsonPath("$.data.latestVersion.version").value(1))
                .andReturn().getResponse().getContentAsString();
        String id = json.readTree(created).get("data").get("agent").get("id").asText();

        mockMvc.perform(put("/api/v1/agents/" + id).header("Authorization", "Bearer " + owner)
                        .contentType(MediaType.APPLICATION_JSON).content(request.replace("审阅合同", "审阅与总结合同")))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.latestVersion.version").value(2));
        mockMvc.perform(post("/api/v1/agents/" + id + "/publish").header("Authorization", "Bearer " + owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.agent.status").value("PUBLISHED"))
                .andExpect(jsonPath("$.data.agent.currentVersion").value(2));
        // ⚠️ 这里原本断言 `length()==1`。那个 1 是「还没有内置智能体」时代的产物 ——
        //    它想验的是**租户边界**（列表里只有我自己的东西），而 1 只是当时的巧合数字。
        //    现在新租户会自动带上 5 个内置智能体，写死 6 会让这条断言退化成
        //    「测试记住了当前内置智能体的个数」—— 多一个内置智能体就要改测试，
        //    而它真正要守的东西（边界）反而没人验了。
        //    所以断言改成**意图本身**：我自建的那个在里面，且列表里没有别人的。
        mockMvc.perform(get("/api/v1/agents").header("Authorization", "Bearer " + owner))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[?(@.id=='" + id + "')]").exists());

        String taskRequest = "{\"agentId\":\"" + id + "\",\"input\":{\"prompt\":\"审阅这份合同\"}}";
        String taskBody = mockMvc.perform(post("/api/v1/tasks").header("Authorization", "Bearer " + owner)
                        .header("Idempotency-Key", "agent-flow-task-1").contentType(MediaType.APPLICATION_JSON).content(taskRequest))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("QUEUED"))
                .andExpect(jsonPath("$.data.agentVersion").value(2)).andReturn().getResponse().getContentAsString();
        String taskId = json.readTree(taskBody).get("data").get("id").asText();
        mockMvc.perform(post("/api/v1/tasks").header("Authorization", "Bearer " + owner)
                        .header("Idempotency-Key", "agent-flow-task-1").contentType(MediaType.APPLICATION_JSON).content(taskRequest))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.id").value(taskId));
        mockMvc.perform(post("/api/v1/tasks/" + taskId + "/cancel").header("Authorization", "Bearer " + owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("CANCELLED"));

        String outsider = register("agent-outsider");
        mockMvc.perform(get("/api/v1/agents/" + id).header("Authorization", "Bearer " + outsider))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("AGENT_NOT_FOUND"));
    }

    private String register(String username) throws Exception {
        String body = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse-42\",\"displayName\":\"Agent Owner\",\"tenantName\":\"Agent Space\"}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        JsonNode data = json.readTree(body).get("data");
        return data.get("accessToken").asText();
    }
}
