package com.fenghou.platform.auth;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HexFormat;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.stereotype.Service;

@Service
public class TokenService {
    private final JwtEncoder encoder;
    private final long accessMinutes;
    private final long refreshDays;

    public TokenService(JwtEncoder encoder,
            @Value("${fenghou.security.access-token-minutes}") long accessMinutes,
            @Value("${fenghou.security.refresh-token-days}") long refreshDays) {
        this.encoder = encoder;
        this.accessMinutes = accessMinutes;
        this.refreshDays = refreshDays;
    }

    public String access(UUID userId, UUID tenantId, String role) {
        Instant now = Instant.now();
        JwtClaimsSet claims = JwtClaimsSet.builder().issuer("fenghou-platform").issuedAt(now)
                .expiresAt(now.plus(accessMinutes, ChronoUnit.MINUTES)).subject(userId.toString())
                .claim("tenant_id", tenantId.toString()).claim("role", role).build();
        return encoder.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).build(), claims)).getTokenValue();
    }

    public String newRefreshToken() { return UUID.randomUUID() + "." + UUID.randomUUID(); }
    public Instant refreshExpiry() { return Instant.now().plus(refreshDays, ChronoUnit.DAYS); }

    public String hash(String value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(java.nio.charset.StandardCharsets.UTF_8))); }
        catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }
}
