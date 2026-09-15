package com.fenghou.platform.config;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

class ProductionSecurityBaselineTest {
    @Test
    void productionProfileRequiresSecretsAndHidesErrors() throws IOException {
        String yaml = Files.readString(Path.of("src/main/resources/application-production.yml"));
        assertTrue(yaml.contains("password: ${FENGHOU_DB_PASSWORD}"));
        assertTrue(yaml.contains("password: ${FENGHOU_REDIS_PASSWORD}"));
        assertTrue(yaml.contains("jwt-secret: ${FENGHOU_JWT_SECRET}"));
        assertTrue(yaml.contains("include-stacktrace: never"));
        assertFalse(yaml.contains("fenghou_dev_only"));
    }

    @Test
    void reverseProxyPreservesHttpsAndStreamsWithoutBuffering() throws IOException {
        String nginx = Files.readString(Path.of("../deploy/nginx/fenghou.conf.template"));
        assertTrue(nginx.contains("ssl_protocols TLSv1.2 TLSv1.3"));
        assertTrue(nginx.contains("proxy_set_header X-Forwarded-Proto https"));
        assertTrue(nginx.contains("proxy_buffering off"));
        assertTrue(nginx.contains("Strict-Transport-Security"));
        assertTrue(nginx.contains("deny all"));
    }

    @Test
    void composeRequiresDistinctInfrastructureSecretsAndLocalBindings() throws IOException {
        String compose = Files.readString(Path.of("../deploy/docker/compose.yml"));
        assertTrue(compose.contains("SPRING_PROFILES_ACTIVE: production"));
        assertTrue(compose.contains("FENGHOU_DB_PASSWORD:?"));
        assertTrue(compose.contains("FENGHOU_REDIS_PASSWORD:?"));
        assertTrue(compose.contains("--requirepass"));
        assertTrue(compose.contains("127.0.0.1:8080:8080"));
        assertFalse(compose.contains("fenghou_dev_only"));
    }
}
