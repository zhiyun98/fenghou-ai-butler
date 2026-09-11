package com.fenghou.platform.task;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
class ActionApprovalFlowTest {
    @Autowired MockMvc mockMvc;
    @Autowired ObjectMapper json;

    @Test
    void approvalIsBoundToExactArgumentsAndCanOnlyBeConsumedOnce() throws Exception {
        String unique = UUID.randomUUID().toString();
        String token = register("approval-" + unique.substring(0, 8));
        String device = data(postJson("/api/v1/devices", token, "{\"name\":\"Approval Runner\"}"), "id");
        String agentBody = postJson("/api/v1/agents", token,
                "{\"name\":\"审批助手\",\"description\":\"审批测试\",\"systemPrompt\":\"安全执行\",\"modelConfig\":{\"model\":\"test\"},\"toolGrants\":[\"workspace.write\"],\"knowledgeBindings\":[]}");
        String agent = json.readTree(agentBody).path("data").path("agent").path("id").asText();
        mockMvc.perform(post("/api/v1/agents/" + agent + "/publish").header("Authorization", bearer(token)))
                .andExpect(status().isOk());
        String task = data(mockMvc.perform(post("/api/v1/tasks").header("Authorization", bearer(token))
                        .header("Idempotency-Key", "task-" + unique).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"agentId\":\"" + agent + "\",\"deviceId\":\"" + device + "\",\"input\":{\"prompt\":\"write\"}}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString(), "id");
        String claimed = mockMvc.perform(post("/api/v1/devices/" + device + "/tasks/claim")
                        .header("Authorization", bearer(token)))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String lease = json.readTree(claimed).path("data").path("leaseToken").asText();
        mockMvc.perform(post("/api/v1/tasks/" + task + "/start").header("Authorization", bearer(token))
                        .header("X-Task-Lease", lease)).andExpect(status().isOk());

        String args = "{\"path\":\"report.md\",\"content\":\"approved\"}";
        String approvalBody = mockMvc.perform(post("/api/v1/tasks/" + task + "/approvals")
                        .header("Authorization", bearer(token)).header("Idempotency-Key", "approval-" + unique)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"actionType\":\"workspace.write\",\"riskLevel\":\"HIGH\",\"description\":\"写入报告\",\"arguments\":" + args + "}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("PENDING"))
                .andReturn().getResponse().getContentAsString();
        String approval = json.readTree(approvalBody).path("data").path("id").asText();
        mockMvc.perform(get("/api/v1/approvals").header("Authorization", bearer(token)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data[0].id").value(approval));
        mockMvc.perform(post("/api/v1/approvals/" + approval + "/decision")
                        .header("Authorization", bearer(token)).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"APPROVE\",\"note\":\"允许本次写入\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("APPROVED"));

        mockMvc.perform(post("/api/v1/approvals/" + approval + "/consume")
                        .header("Authorization", bearer(token)).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"actionType\":\"workspace.write\",\"arguments\":{\"path\":\"report.md\",\"content\":\"changed\"}}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("APPROVAL_CONSUME_INVALID"));
        mockMvc.perform(post("/api/v1/approvals/" + approval + "/consume")
                        .header("Authorization", bearer(token)).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"actionType\":\"workspace.write\",\"arguments\":" + args + "}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("CONSUMED"));
        mockMvc.perform(post("/api/v1/approvals/" + approval + "/consume")
                        .header("Authorization", bearer(token)).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"actionType\":\"workspace.write\",\"arguments\":" + args + "}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("APPROVAL_CONSUME_INVALID"));
    }

    private String register(String username) throws Exception {
        String body = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse-42\",\"displayName\":\"Owner\",\"tenantName\":\"Approval Space\"}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        return json.readTree(body).path("data").path("accessToken").asText();
    }

    private String postJson(String path, String token, String body) throws Exception {
        return mockMvc.perform(post(path).header("Authorization", bearer(token))
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    }

    private String data(String body, String field) throws Exception {
        return json.readTree(body).path("data").path(field).asText();
    }

    private String bearer(String token) {
        return "Bearer " + token;
    }
}
