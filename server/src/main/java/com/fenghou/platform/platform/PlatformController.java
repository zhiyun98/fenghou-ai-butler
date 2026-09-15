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
    private final boolean streamEnabled;
    private final long pingIntervalMs;

    public PlatformController(@Value("${fenghou.version}") String version,
            @Value("${fenghou.stream.enabled:true}") boolean streamEnabled,
            @Value("${fenghou.stream.ping-interval-ms:20000}") long pingIntervalMs) {
        this.version = version;
        this.streamEnabled = streamEnabled;
        this.pingIntervalMs = pingIntervalMs;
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
                "serverTime", Instant.now().toString(),
                // 客户端据此决定「订阅流」还是「退回轮询」，不必把服务端的能力写死在客户端。
                "stream", Map.of("enabled", streamEnabled, "pingIntervalMs", pingIntervalMs)));
    }
}
