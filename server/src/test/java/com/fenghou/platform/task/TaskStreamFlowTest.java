package com.fenghou.platform.task;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * 流式推送（M-Stream）的行为测试。
 *
 * 关注三件事：推得对不对（内容与时机）、该不该推（设备过滤与越权）、推得动推不动（订阅上限）。
 */
@SpringBootTest
@AutoConfigureMockMvc
class TaskStreamFlowTest {
    @Autowired MockMvc mockMvc;
    @Autowired ObjectMapper json;

    @Test
    void deviceStreamOnlyWakesTheTargetDevice() throws Exception {
        String token = register("stream-device-owner");
        String deviceA = data(postJson("/api/v1/devices", token, "{\"name\":\"节点 A\"}"), "id");
        String deviceB = data(postJson("/api/v1/devices", token, "{\"name\":\"节点 B\"}"), "id");
        String agent = publishAgent(token, "流式设备助手");

        MvcResult stream = subscribe("/api/v1/devices/" + deviceA + "/stream", token);
        assertThat(content(stream)).contains("snapshot").contains(deviceA);

        // 指派给另一台设备的任务不该唤醒本设备，否则同租户下每台机器都会被无谓叫醒。
        createTask(token, agent, deviceB, "stream-for-device-b");
        assertThat(content(stream)).doesNotContain("task.available");

        // 指派给本设备的任务必须推过来，并带上 taskId 供其立即认领。
        String taskId = createTask(token, agent, deviceA, "stream-for-device-a");
        String afterTarget = content(stream);
        assertThat(afterTarget).contains("task.available").contains(taskId);
    }

    @Test
    void taskStreamPushesSnapshotAndEveryTransition() throws Exception {
        String token = register("stream-task-owner");
        String device = data(postJson("/api/v1/devices", token, "{\"name\":\"执行节点\"}"), "id");
        String agent = publishAgent(token, "流式任务助手");
        String taskId = createTask(token, agent, device, "stream-task-transitions");

        MvcResult stream = subscribe("/api/v1/tasks/" + taskId + "/stream", token);
        // 快照必须带全量状态：订阅方靠它完成首次渲染与重连对齐，不必再补一次 REST 查询。
        String snapshot = content(stream);
        assertThat(snapshot).contains("snapshot").contains("QUEUED").contains(taskId);

        String lease = leaseOf(claim(token, device));
        mockMvc.perform(post("/api/v1/tasks/" + taskId + "/start").header("Authorization", "Bearer " + token)
                        .header("X-Task-Lease", lease))
                .andExpect(status().isOk());
        assertThat(content(stream)).contains("DISPATCHED").contains("RUNNING");

        mockMvc.perform(post("/api/v1/tasks/" + taskId + "/events").header("Authorization", "Bearer " + token)
                        .header("X-Task-Lease", lease).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"eventType\":\"TOOL_REQUESTED\",\"summary\":\"正在读取资料\",\"details\":{\"tool\":\"workspace.read\"}}"))
                .andExpect(status().isOk());
        String withEvent = content(stream);
        assertThat(withEvent).contains("event").contains("正在读取资料").contains("workspace.read");

        mockMvc.perform(post("/api/v1/tasks/" + taskId + "/complete").header("Authorization", "Bearer " + token)
                        .header("X-Task-Lease", lease).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"result\":{\"text\":\"流式结果已送达\"}}"))
                .andExpect(status().isOk());
        // 完成事件要自带 result，订阅方拿到就能直接渲染最终答复。
        String finished = content(stream);
        assertThat(finished).contains("SUCCEEDED").contains("流式结果已送达");
    }

    @Test
    void taskStreamRejectsUnknownTaskAndForeignDevice() throws Exception {
        String owner = register("stream-foreign-owner");
        String device = data(postJson("/api/v1/devices", owner, "{\"name\":\"拥有者的节点\"}"), "id");
        String intruder = register("stream-foreign-intruder");

        // 不存在的任务：应当报错，而不是留下一个永远收不到消息的空订阅。
        mockMvc.perform(get("/api/v1/tasks/" + java.util.UUID.randomUUID() + "/stream")
                        .header("Authorization", "Bearer " + owner))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("TASK_NOT_FOUND"));

        // 别人的设备：越权订阅必须被挡在订阅登记之前。
        mockMvc.perform(get("/api/v1/devices/" + device + "/stream").header("Authorization", "Bearer " + intruder))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("DEVICE_NOT_FOUND"));
    }

    @Test
    void subscriberLimitIsEnforced() throws Exception {
        String token = register("stream-limit-owner");
        String device = data(postJson("/api/v1/devices", token, "{\"name\":\"限额节点\"}"), "id");
        String agent = publishAgent(token, "限额助手");
        String taskId = createTask(token, agent, device, "stream-limit-task");

        // 测试配置把单任务订阅上限压到 2，第三条必须被拒，避免连接数被单个任务吃光。
        subscribe("/api/v1/tasks/" + taskId + "/stream", token);
        subscribe("/api/v1/tasks/" + taskId + "/stream", token);
        mockMvc.perform(get("/api/v1/tasks/" + taskId + "/stream").header("Authorization", "Bearer " + token))
                .andExpect(status().isTooManyRequests()).andExpect(jsonPath("$.code").value("STREAM_SUBSCRIBER_LIMIT"));
    }

    /** 发起订阅并等到异步请求真正开始，返回可反复读取的响应句柄。 */
    private MvcResult subscribe(String path, String token) throws Exception {
        return mockMvc.perform(get(path).header("Authorization", "Bearer " + token))
                .andExpect(request().asyncStarted()).andReturn();
    }

    private String content(MvcResult result) throws Exception {
        // SSE 响应头只声明 text/event-stream、不带 charset，
        // MockHttpServletResponse 会按默认的 ISO-8859-1 解码 —— 中文会被读成乱码（服务端发的其实是 UTF-8）。
        return result.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    }

    private String claim(String token, String device) throws Exception {
        return postJson("/api/v1/devices/" + device + "/tasks/claim", token, "");
    }

    private String leaseOf(String claimBody) throws Exception {
        return json.readTree(claimBody).path("data").path("leaseToken").asText();
    }

    private String createTask(String token, String agent, String device, String idempotencyKey) throws Exception {
        String body = mockMvc.perform(post("/api/v1/tasks").header("Authorization", "Bearer " + token)
                        .header("Idempotency-Key", idempotencyKey).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"agentId\":\"" + agent + "\",\"deviceId\":\"" + device + "\",\"input\":{\"text\":\"跑一下\"}}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        return json.readTree(body).path("data").path("id").asText();
    }

    private String publishAgent(String token, String name) throws Exception {
        String body = postJson("/api/v1/agents", token,
                "{\"name\":\"" + name + "\",\"description\":\"流式测试\",\"systemPrompt\":\"安全执行\",\"modelConfig\":{\"model\":\"test\"},\"toolGrants\":[\"workspace.read\"],\"knowledgeBindings\":[]}");
        String agent = json.readTree(body).path("data").path("agent").path("id").asText();
        mockMvc.perform(post("/api/v1/agents/" + agent + "/publish").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
        return agent;
    }

    private String register(String username) throws Exception {
        String body = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse-42\",\"displayName\":\"Owner\",\"tenantName\":\"Stream Space\"}"))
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
