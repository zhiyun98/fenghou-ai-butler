package com.fenghou.platform.auth;

import com.fenghou.platform.common.ApiException;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

@Service
public class LoginRateLimiter {
    private final StringRedisTemplate redis;
    private final boolean enabled;
    private final int maxAttempts;

    public LoginRateLimiter(StringRedisTemplate redis,
            @Value("${fenghou.security.login-rate-limit.enabled:true}") boolean enabled,
            @Value("${fenghou.security.login-rate-limit.max-attempts:10}") int maxAttempts) {
        this.redis = redis; this.enabled = enabled; this.maxAttempts = maxAttempts;
    }

    public void check(String identity) {
        if (!enabled) return;
        String key = "fenghou:login:" + Integer.toHexString(identity.hashCode());
        try {
            Long count = redis.opsForValue().increment(key);
            if (count != null && count == 1) redis.expire(key, Duration.ofMinutes(1));
            if (count != null && count > maxAttempts) {
                throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "LOGIN_RATE_LIMITED", "登录尝试过多，请稍后再试");
            }
        } catch (RedisConnectionFailureException unavailable) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "AUTH_GUARD_UNAVAILABLE", "登录保护服务暂时不可用");
        }
    }

    public void success(String identity) {
        if (!enabled) return;
        try { redis.delete("fenghou:login:" + Integer.toHexString(identity.hashCode())); }
        catch (RedisConnectionFailureException ignored) { /* authentication already succeeded */ }
    }
}
