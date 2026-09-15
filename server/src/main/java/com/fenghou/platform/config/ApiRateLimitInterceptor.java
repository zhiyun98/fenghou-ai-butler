package com.fenghou.platform.config;

import com.fenghou.platform.common.ApiException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.HexFormat;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

/** Redis-backed fixed-window limiter shared by every platform instance. */
@Component
public class ApiRateLimitInterceptor implements HandlerInterceptor {
    private final StringRedisTemplate redis;
    private final boolean enabled;
    private final int requestsPerMinute;
    private final int taskCreatesPerMinute;

    public ApiRateLimitInterceptor(StringRedisTemplate redis,
            @Value("${fenghou.security.api-rate-limit.enabled:true}") boolean enabled,
            @Value("${fenghou.security.api-rate-limit.requests-per-minute:120}") int requestsPerMinute,
            @Value("${fenghou.security.api-rate-limit.task-creates-per-minute:30}") int taskCreatesPerMinute) {
        this.redis = redis;
        this.enabled = enabled;
        this.requestsPerMinute = Math.max(1, requestsPerMinute);
        this.taskCreatesPerMinute = Math.max(1, taskCreatesPerMinute);
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if (!enabled || "OPTIONS".equals(request.getMethod())) return true;
        String path = request.getRequestURI();
        if (path.equals("/") || path.startsWith("/actuator/") || path.equals("/api/v1/platform/health")
                || path.startsWith("/api/v1/auth/") || path.equals("/api/v1/miniapp/session")
                || path.endsWith("/stream")) return true;

        boolean taskCreate = "POST".equals(request.getMethod()) && path.equals("/api/v1/tasks");
        int limit = taskCreate ? taskCreatesPerMinute : requestsPerMinute;
        String bucket = taskCreate ? "task-create" : "api";
        String identity = authenticatedIdentity(request);
        String key = "fenghou:rate:" + bucket + ":" + digest(identity);
        try {
            Long count = redis.opsForValue().increment(key);
            if (count != null && count == 1) redis.expire(key, Duration.ofMinutes(1));
            long remaining = Math.max(0, limit - (count == null ? 0 : count));
            response.setHeader("X-RateLimit-Limit", String.valueOf(limit));
            response.setHeader("X-RateLimit-Remaining", String.valueOf(remaining));
            if (count != null && count > limit) {
                response.setHeader("Retry-After", "60");
                throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "API_RATE_LIMITED", "请求过于频繁，请稍后再试");
            }
            return true;
        } catch (DataAccessException unavailable) {
            // 查询可以降级，产生副作用的请求必须保持保护生效。
            if ("GET".equals(request.getMethod()) || "HEAD".equals(request.getMethod())) return true;
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "RATE_GUARD_UNAVAILABLE", "请求保护服务暂时不可用");
        }
    }

    private String authenticatedIdentity(HttpServletRequest request) {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.isAuthenticated() && !"anonymousUser".equals(auth.getName())) return "user:" + auth.getName();
        return "ip:" + request.getRemoteAddr();
    }

    private String digest(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8))).substring(0, 24);
        } catch (Exception impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
