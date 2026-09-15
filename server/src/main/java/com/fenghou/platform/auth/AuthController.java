package com.fenghou.platform.auth;

import com.fenghou.platform.common.ApiResponse;
import jakarta.validation.Valid;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.Map;
import java.util.UUID;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;

@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {
    private final AuthService auth;
    public AuthController(AuthService auth) { this.auth = auth; }

    @PostMapping("/register")
    ApiResponse<AuthService.AuthResult> register(@Valid @RequestBody RegisterRequest request) {
        return ApiResponse.ok(auth.register(request.username(), request.password(), request.displayName(), request.tenantName()));
    }
    @PostMapping("/login")
    ApiResponse<AuthService.AuthResult> login(@Valid @RequestBody LoginRequest request, HttpServletRequest http) {
        return ApiResponse.ok(auth.login(request.username(), request.password(), http.getRemoteAddr()));
    }
    @PostMapping("/refresh")
    ApiResponse<AuthService.AuthResult> refresh(@Valid @RequestBody RefreshRequest request) {
        return ApiResponse.ok(auth.refresh(request.refreshToken()));
    }
    @PostMapping("/logout")
    ApiResponse<Map<String, Boolean>> logout(@Valid @RequestBody RefreshRequest request) {
        auth.logout(request.refreshToken());
        return ApiResponse.ok(Map.of("revoked", true));
    }
    @PostMapping("/switch-tenant")
    ApiResponse<AuthService.AuthResult> switchTenant(@AuthenticationPrincipal Jwt jwt,
            @Valid @RequestBody SwitchTenantRequest request) {
        return ApiResponse.ok(auth.switchTenant(UUID.fromString(jwt.getSubject()), request.tenantId()));
    }
    @PostMapping("/change-password")
    ApiResponse<Map<String, Boolean>> changePassword(@AuthenticationPrincipal Jwt jwt,
            @Valid @RequestBody ChangePasswordRequest request) {
        auth.changePassword(UUID.fromString(jwt.getSubject()),
                UUID.fromString(jwt.getClaimAsString("tenant_id")), request.currentPassword(), request.newPassword());
        return ApiResponse.ok(Map.of("sessionsRevoked", true));
    }

    public record RegisterRequest(
            @NotBlank @Pattern(regexp = "[A-Za-z0-9_.-]{3,40}") String username,
            @NotBlank @Size(min = 8, max = 72) String password,
            @NotBlank @Size(max = 120) String displayName,
            @NotBlank @Size(max = 120) String tenantName) {}
    public record LoginRequest(@NotBlank String username, @NotBlank String password) {}
    public record RefreshRequest(@NotBlank String refreshToken) {}
    public record SwitchTenantRequest(@jakarta.validation.constraints.NotNull UUID tenantId) {}
    public record ChangePasswordRequest(@NotBlank String currentPassword,
            @NotBlank @Size(min = 8, max = 72) String newPassword) {}
}
