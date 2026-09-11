package com.fenghou.platform.task;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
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
class TaskDispatchFlowTest {
    @Autowired MockMvc mockMvc;
    @Autowired ObjectMapper json;

    @Test
    void deviceClaimsStartsAndCompletesTaskWithLease() throws Exception {
        String token = register("dispatch-owner");
        String device = data(postJson("/api/v1/devices", token, "{\"name\":\"Desktop Runner\"}"), "id");
        String agentBody = postJson("/api/v1/agents", token,
                "{\"name\":\"执行助手\",\"description\":\"执行测试\",\"systemPrompt\":\"安全执行\",\"modelConfig\":{\"model\":\"test\"},\"toolGrants\":[\"workspace.read\"],\"knowledgeBindings\":[]}");
        String agent = json.readTree(agentBody).path("data").path("agent").path("id").asText();
        mockMvc.perform(post("/api/v1/agents/" + agent + "/publish").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
        String taskBody = mockMvc.perform(post("/api/v1/tasks").header("Authorization", "Bearer " + token)
                        .header("Idempotency-Key", "dispatch-flow-1").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"agentId\":\"" + agent + "\",\"deviceId\":\"" + device + "\",\"input\":{\"prompt\":\"run\"}}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String task = json.readTree(taskBody).path("data").path("id").asText();

        String claimed = mockMvc.perform(post("/api/v1/devices/" + device + "/tasks/claim")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.claimed").value(true))
                .andExpect(jsonPath("$.data.task.status").value("DISPATCHED"))
                .andExpect(jsonPath("$.data.task.systemPrompt").value("安全执行"))
                .andReturn().getResponse().getContentAsString();
        String lease = json.readTree(claimed).path("data").path("leaseToken").asText();

        mockMvc.perform(post("/api/v1/tasks/" + task + "/start").header("Authorization", "Bearer " + token)
                        .header("X-Task-Lease", "wrong"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("TASK_LEASE_INVALID"));
        mockMvc.perform(post("/api/v1/tasks/" + task + "/start").header("Authorization", "Bearer " + token)
                        .header("X-Task-Lease", lease))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("RUNNING"));
        mockMvc.perform(post("/api/v1/tasks/" + task + "/lease/renew").header("Authorization", "Bearer " + token)
                        .header("X-Task-Lease", "wrong"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("TASK_LEASE_INVALID"));
        mockMvc.perform(post("/api/v1/tasks/" + task + "/lease/renew").header("Authorization", "Bearer " + token)
                        .header("X-Task-Lease", lease))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("RUNNING"));
        mockMvc.perform(post("/api/v1/tasks/" + task + "/events").header("Authorization", "Bearer " + token)
                        .header("X-Task-Lease", lease).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"eventType\":\"TOOL_REQUESTED\",\"summary\":\"请求读取文件\",\"details\":{\"tool\":\"workspace.read\"}}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.id").isNotEmpty());
        mockMvc.perform(post("/api/v1/tasks/" + task + "/events").header("Authorization", "Bearer " + token)
                        .header("X-Task-Lease", "wrong").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"eventType\":\"MODEL_COMPLETED\",\"summary\":\"伪造完成\"}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("TASK_LEASE_INVALID"));
        mockMvc.perform(get("/api/v1/tasks/" + task + "/events").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data[0].eventType").value("TOOL_REQUESTED"))
                .andExpect(jsonPath("$.data[0].details.tool").value("workspace.read"));
        mockMvc.perform(post("/api/v1/tasks/" + task + "/complete").header("Authorization", "Bearer " + token)
                        .header("X-Task-Lease", lease).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"result\":{\"answer\":\"done\"}}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("SUCCEEDED"))
                .andExpect(jsonPath("$.data.result.answer").value("done"));
        mockMvc.perform(post("/api/v1/devices/" + device + "/tasks/claim")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.claimed").value(false));
    }

    private String register(String username) throws Exception {
        String body = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse-42\",\"displayName\":\"Owner\",\"tenantName\":\"Dispatch Space\"}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        return json.readTree(body).path("data").path("accessToken").asText();
    }

    private String postJson(String path, String token, String body) throws Exception {
        return mockMvc.perform(post(path).header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    }

    private String data(String body, String field) throws Exception {
        JsonNode node = json.readTree(body).path("data").path(field);
        return node.asText();
    }
}
