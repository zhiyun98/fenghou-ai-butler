package com.fenghou.platform.miniapp;

import com.fenghou.platform.auth.AuthService;
import com.fenghou.platform.common.ApiResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.Map;
import java.util.UUID;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/miniapp")
public class MiniappController {
    private final MiniappService miniapp;
    public MiniappController(MiniappService miniapp) { this.miniapp = miniapp; }

    @PostMapping("/session")
    ApiResponse<AuthService.AuthResult> session(@Valid @RequestBody SessionRequest request) {
        return ApiResponse.ok(miniapp.login(request.code()));
    }

    @PostMapping("/devices")
    ApiResponse<MiniappService.DeviceBinding> bindDevice(@AuthenticationPrincipal Jwt jwt,
            @Valid @RequestBody BindDeviceRequest request) {
        return ApiResponse.ok(miniapp.bindDevice(UUID.fromString(jwt.getSubject()),
                UUID.fromString(jwt.getClaimAsString("tenant_id")), request.clientDeviceId(), request.name()));
    }

    public record SessionRequest(@NotBlank @Size(max = 512) String code) {}
    public record BindDeviceRequest(@NotBlank @Pattern(regexp = "[A-Za-z0-9_.:-]{8,128}") String clientDeviceId,
            @NotBlank @Size(max = 120) String name) {}
}
