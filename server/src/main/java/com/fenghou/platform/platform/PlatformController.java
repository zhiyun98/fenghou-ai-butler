package com.fenghou.platform.platform;

import com.fenghou.platform.common.ApiResponse;
import java.time.Instant;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/platform")
public class PlatformController {
    private final String version;

    public PlatformController(@Value("${fenghou.version}") String version) {
        this.version = version;
    }

    @GetMapping("/")
    ApiResponse<Map<String, Object>> root() {
        return ApiResponse.ok(Map.of(
                "service", "fenghou-server",
                "status", "UP",
                "version", version,
                "health", "/api/v1/platform/health"));
    }

    @GetMapping("/health")
    ApiResponse<Map<String, Object>> health() {
        return ApiResponse.ok(Map.of(
                "service", "fenghou-server",
                "status", "UP",
                "version", version,
                "serverTime", Instant.now().toString()));
    }
}
