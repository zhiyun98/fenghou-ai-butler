package com.fenghou.platform.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fenghou.platform.common.ApiException;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

class ApiRateLimitInterceptorTest {
    private StringRedisTemplate redis;
    private ValueOperations<String, String> values;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        redis = org.mockito.Mockito.mock(StringRedisTemplate.class);
        values = org.mockito.Mockito.mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        SecurityContextHolder.getContext().setAuthentication(
                UsernamePasswordAuthenticationToken.authenticated("member-1", "n/a", java.util.List.of()));
    }

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void allowsRequestWithinLimitAndWritesHeaders() {
        when(values.increment(anyString())).thenReturn(1L);
        ApiRateLimitInterceptor limiter = new ApiRateLimitInterceptor(redis, true, 2, 1);
        MockHttpServletResponse response = new MockHttpServletResponse();

        assertTrue(limiter.preHandle(request("GET", "/api/v1/tasks"), response, new Object()));
        assertEquals("2", response.getHeader("X-RateLimit-Limit"));
        assertEquals("1", response.getHeader("X-RateLimit-Remaining"));
        verify(redis).expire(anyString(), org.mockito.ArgumentMatchers.any());
    }

    @Test
    void rejectsRequestAboveLimit() {
        when(values.increment(anyString())).thenReturn(3L);
        ApiRateLimitInterceptor limiter = new ApiRateLimitInterceptor(redis, true, 2, 1);
        MockHttpServletResponse response = new MockHttpServletResponse();

        ApiException error = assertThrows(ApiException.class,
                () -> limiter.preHandle(request("GET", "/api/v1/tasks"), response, new Object()));
        assertEquals(HttpStatus.TOO_MANY_REQUESTS, error.status());
        assertEquals("API_RATE_LIMITED", error.code());
        assertEquals("60", response.getHeader("Retry-After"));
        assertEquals("0", response.getHeader("X-RateLimit-Remaining"));
    }

    @Test
    void usesSeparateLowerLimitForTaskCreation() {
        when(values.increment(anyString())).thenReturn(2L);
        ApiRateLimitInterceptor limiter = new ApiRateLimitInterceptor(redis, true, 100, 1);
        MockHttpServletResponse response = new MockHttpServletResponse();

        ApiException error = assertThrows(ApiException.class,
                () -> limiter.preHandle(request("POST", "/api/v1/tasks"), response, new Object()));
        assertEquals("API_RATE_LIMITED", error.code());
        assertEquals("1", response.getHeader("X-RateLimit-Limit"));
        verify(values).increment(org.mockito.ArgumentMatchers.contains(":task-create:"));
    }

    @Test
    void allowsReadWhenRedisIsUnavailable() {
        when(values.increment(anyString())).thenThrow(new DataAccessResourceFailureException("offline"));
        ApiRateLimitInterceptor limiter = new ApiRateLimitInterceptor(redis, true, 2, 1);

        assertTrue(limiter.preHandle(request("GET", "/api/v1/tasks"), new MockHttpServletResponse(), new Object()));
    }

    @Test
    void rejectsWriteWhenRedisIsUnavailable() {
        when(values.increment(anyString())).thenThrow(new DataAccessResourceFailureException("offline"));
        ApiRateLimitInterceptor limiter = new ApiRateLimitInterceptor(redis, true, 2, 1);

        ApiException error = assertThrows(ApiException.class,
                () -> limiter.preHandle(request("POST", "/api/v1/devices"), new MockHttpServletResponse(), new Object()));
        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, error.status());
        assertEquals("RATE_GUARD_UNAVAILABLE", error.code());
    }

    @ParameterizedTest
    @MethodSource("excludedRequests")
    void skipsExcludedRequests(String method, String path) {
        ApiRateLimitInterceptor limiter = new ApiRateLimitInterceptor(redis, true, 2, 1);

        assertTrue(limiter.preHandle(request(method, path), new MockHttpServletResponse(), new Object()));
        verify(values, never()).increment(anyString());
    }

    private static Stream<Arguments> excludedRequests() {
        return Stream.of(
                Arguments.of("GET", "/api/v1/platform/health"),
                Arguments.of("POST", "/api/v1/auth/login"),
                Arguments.of("POST", "/api/v1/miniapp/session"),
                Arguments.of("GET", "/api/v1/tasks/task-1/stream"),
                Arguments.of("OPTIONS", "/api/v1/tasks"));
    }

    private MockHttpServletRequest request(String method, String path) {
        MockHttpServletRequest request = new MockHttpServletRequest(method, path);
        request.setRemoteAddr("192.0.2.10");
        return request;
    }
}
