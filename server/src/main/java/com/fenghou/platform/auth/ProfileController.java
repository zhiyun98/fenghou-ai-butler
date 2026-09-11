package com.fenghou.platform.auth;

import com.fenghou.platform.common.ApiResponse;
import java.util.Map;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/me")
public class ProfileController {
    @GetMapping
    ApiResponse<Map<String, String>> me(@AuthenticationPrincipal Jwt jwt) {
        return ApiResponse.ok(Map.of("userId", jwt.getSubject(), "tenantId", jwt.getClaimAsString("tenant_id"), "role", jwt.getClaimAsString("role")));
    }
}
