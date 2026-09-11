package com.fenghou.platform.auth;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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
class IdentityFlowTest {
    @Autowired MockMvc mockMvc;
    @Autowired ObjectMapper json;

    @Test
    void registerAuthenticateRegisterDeviceAndRotateRefreshToken() throws Exception {
        String body = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"owner01\",\"password\":\"correct-horse-42\",\"displayName\":\"Owner\",\"tenantName\":\"Acme\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.tenant.role").value("OWNER"))
                .andReturn().getResponse().getContentAsString();
        JsonNode data = json.readTree(body).get("data");
        String access = data.get("accessToken").asText();
        String refresh = data.get("refreshToken").asText();

        mockMvc.perform(get("/api/v1/me").header("Authorization", "Bearer " + access))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.role").value("OWNER"));
        String deviceBody = mockMvc.perform(post("/api/v1/devices").header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"name\":\"Office PC\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("ONLINE"))
                .andReturn().getResponse().getContentAsString();
        String deviceId = json.readTree(deviceBody).get("data").get("id").asText();
        mockMvc.perform(post("/api/v1/devices/" + deviceId + "/heartbeat")
                        .header("Authorization", "Bearer " + access).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.id").value(deviceId));
        mockMvc.perform(get("/api/v1/devices").header("Authorization", "Bearer " + access))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.length()").value(1));

        mockMvc.perform(post("/api/v1/auth/refresh").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refreshToken\":\"" + refresh + "\"}"))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/v1/auth/refresh").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refreshToken\":\"" + refresh + "\"}"))
                .andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value("INVALID_REFRESH_TOKEN"));
    }

    @Test
    void rejectsDuplicateUsernameAndAnonymousDeviceAccess() throws Exception {
        String registration = "{\"username\":\"duplicate\",\"password\":\"correct-horse-42\",\"displayName\":\"One\",\"tenantName\":\"One\"}";
        mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON).content(registration)).andExpect(status().isOk());
        mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON).content(registration))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("USERNAME_EXISTS"));
        mockMvc.perform(get("/api/v1/devices")).andExpect(status().isUnauthorized());
    }
}
