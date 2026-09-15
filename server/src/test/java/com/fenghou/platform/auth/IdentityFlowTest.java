package com.fenghou.platform.auth;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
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
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
class IdentityFlowTest {
    @Autowired MockMvc mockMvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;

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
        mockMvc.perform(get("/api/v1/audit-events").header("Authorization", "Bearer " + access))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data[0].action").value("DEVICE_REGISTER"));

        String inviteBody = mockMvc.perform(post("/api/v1/tenant/invitations").header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"role\":\"MEMBER\"}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String inviteCode = json.readTree(inviteBody).get("data").get("code").asText();
        String tenantId = data.get("tenant").get("id").asText();
        String guestBody = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"guest01\",\"password\":\"correct-horse-42\",\"displayName\":\"Guest\",\"tenantName\":\"Guest Home\"}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String guestAccess = json.readTree(guestBody).get("data").get("accessToken").asText();
        String guestUserId = json.readTree(guestBody).get("data").get("user").get("id").asText();
        mockMvc.perform(post("/api/v1/tenant/invitations/accept").header("Authorization", "Bearer " + guestAccess)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"code\":\"" + inviteCode + "\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.tenantId").value(tenantId));
        mockMvc.perform(post("/api/v1/auth/switch-tenant").header("Authorization", "Bearer " + guestAccess)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"tenantId\":\"" + tenantId + "\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.tenant.role").value("MEMBER"));
        mockMvc.perform(patch("/api/v1/tenant/members/" + guestUserId + "/role").header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"role\":\"ADMIN\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.role").value("ADMIN"));
        mockMvc.perform(delete("/api/v1/tenant/members/" + guestUserId).header("Authorization", "Bearer " + access))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.removed").value(true));
        assertAuditExists("TENANT_INVITATION_CREATE");
        assertAuditExists("TENANT_INVITATION_ACCEPT");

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

    @Test
    void changesPasswordAndRevokesExistingRefreshSessions() throws Exception {
        String body = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"password-user\",\"password\":\"old-password-42\",\"displayName\":\"Password User\",\"tenantName\":\"Home\"}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        JsonNode data = json.readTree(body).get("data");
        String access = data.get("accessToken").asText();
        String refresh = data.get("refreshToken").asText();
        mockMvc.perform(post("/api/v1/auth/change-password").header("Authorization", "Bearer " + access)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"currentPassword\":\"old-password-42\",\"newPassword\":\"new-password-84\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.sessionsRevoked").value(true));
        mockMvc.perform(post("/api/v1/auth/refresh").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refreshToken\":\"" + refresh + "\"}"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/v1/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"password-user\",\"password\":\"new-password-84\"}"))
                .andExpect(status().isOk());
        assertAuditExists("PASSWORD_CHANGE");
    }

    @Test
    void auditsLogoutWithoutStoringTheRefreshToken() throws Exception {
        String body = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"logout-user\",\"password\":\"logout-password-42\",\"displayName\":\"Logout User\",\"tenantName\":\"Home\"}"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String refresh = json.readTree(body).get("data").get("refreshToken").asText();

        mockMvc.perform(post("/api/v1/auth/logout").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"refreshToken\":\"" + refresh + "\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.revoked").value(true));

        assertAuditExists("AUTH_LOGOUT");
        Integer leaked = jdbc.queryForObject(
                "SELECT COUNT(*) FROM audit_event WHERE action='AUTH_LOGOUT' AND sanitized_details LIKE ?",
                Integer.class, "%" + refresh + "%");
        org.junit.jupiter.api.Assertions.assertEquals(0, leaked);
    }

    private void assertAuditExists(String action) {
        Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM audit_event WHERE action=?", Integer.class, action);
        org.junit.jupiter.api.Assertions.assertTrue(count != null && count > 0, "missing audit event " + action);
    }
}
