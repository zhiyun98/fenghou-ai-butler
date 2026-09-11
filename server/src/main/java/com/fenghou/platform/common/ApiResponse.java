package com.fenghou.platform.common;

import org.slf4j.MDC;

public record ApiResponse<T>(String code, String message, String requestId, T data) {
    public static <T> ApiResponse<T> ok(T data) {
        return new ApiResponse<>("OK", "success", MDC.get(TraceIdFilter.TRACE_ID), data);
    }

    public static ApiResponse<Void> error(String code, String message) {
        return new ApiResponse<>(code, message, MDC.get(TraceIdFilter.TRACE_ID), null);
    }
}
