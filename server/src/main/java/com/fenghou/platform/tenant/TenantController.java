package com.fenghou.platform.tenant;

import com.fenghou.platform.auth.TokenService;
import com.fenghou.platform.common.ApiException;
import com.fenghou.platform.common.ApiResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import java.security.SecureRandom;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/tenant")
public class TenantController {
    private final JdbcTemplate jdbc;
    private final TokenService tokens;
    private final SecureRandom random = new SecureRandom();
    public TenantController(JdbcTemplate jdbc, TokenService tokens) { this.jdbc = jdbc; this.tokens = tokens; }

    @GetMapping("/members")
    ApiResponse<List<MemberView>> members(@AuthenticationPrincipal Jwt jwt) {
        UUID tenant = tenant(jwt);
        return ApiResponse.ok(jdbc.query("SELECT u.id,u.username,u.display_name,m.role,m.status,m.created_at FROM tenant_member m JOIN platform_user u ON u.id=m.user_id WHERE m.tenant_id=? ORDER BY m.created_at",
                (rs, row) -> new MemberView(rs.getObject("id", UUID.class), rs.getString("username"),
                        rs.getString("display_name"), rs.getString("role"), rs.getString("status"),
                        rs.getObject("created_at", OffsetDateTime.class)), tenant));
    }

    @PostMapping("/invitations")
    @Transactional
    ApiResponse<InvitationView> invite(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody InviteRequest request) {
        requireOwner(jwt);
        byte[] bytes = new byte[24]; random.nextBytes(bytes);
        String code = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        UUID id = UUID.randomUUID(); UUID tenant = tenant(jwt); UUID user = UUID.fromString(jwt.getSubject());
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC), expires = now.plusDays(7);
        jdbc.update("INSERT INTO tenant_invitation(id,tenant_id,invited_by,code_hash,role,status,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?)",
                id, tenant, user, tokens.hash(code), request.role(), "PENDING", expires, now);
        return ApiResponse.ok(new InvitationView(id, code, request.role(), expires));
    }

    @PostMapping("/invitations/accept")
    @Transactional
    ApiResponse<MembershipView> accept(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody AcceptRequest request) {
        UUID user = UUID.fromString(jwt.getSubject());
        Invitation invitation;
        try {
            invitation = jdbc.queryForObject("SELECT id,tenant_id,role,expires_at FROM tenant_invitation WHERE code_hash=? AND status='PENDING'",
                    (rs, row) -> new Invitation(rs.getObject("id", UUID.class), rs.getObject("tenant_id", UUID.class),
                            rs.getString("role"), rs.getObject("expires_at", OffsetDateTime.class)), tokens.hash(request.code()));
        } catch (EmptyResultDataAccessException missing) {
            throw new ApiException(HttpStatus.NOT_FOUND, "INVITATION_NOT_FOUND", "邀请不存在或已使用");
        }
        if (invitation.expiresAt().isBefore(OffsetDateTime.now(ZoneOffset.UTC))) {
            throw new ApiException(HttpStatus.GONE, "INVITATION_EXPIRED", "邀请已过期");
        }
        try {
            jdbc.update("INSERT INTO tenant_member(id,tenant_id,user_id,status,created_at,role) VALUES (?,?,?,?,?,?)",
                    UUID.randomUUID(), invitation.tenantId(), user, "ACTIVE", OffsetDateTime.now(ZoneOffset.UTC), invitation.role());
        } catch (DataIntegrityViolationException existing) {
            throw new ApiException(HttpStatus.CONFLICT, "ALREADY_TENANT_MEMBER", "已经是该空间成员");
        }
        jdbc.update("UPDATE tenant_invitation SET status='ACCEPTED',accepted_by=?,accepted_at=? WHERE id=? AND status='PENDING'",
                user, OffsetDateTime.now(ZoneOffset.UTC), invitation.id());
        return ApiResponse.ok(new MembershipView(invitation.tenantId(), invitation.role()));
    }

    private UUID tenant(Jwt jwt) { return UUID.fromString(jwt.getClaimAsString("tenant_id")); }
    private void requireOwner(Jwt jwt) {
        if (!"OWNER".equals(jwt.getClaimAsString("role"))) throw new ApiException(HttpStatus.FORBIDDEN, "INSUFFICIENT_ROLE", "仅空间所有者可邀请成员");
    }
    public record InviteRequest(@NotBlank @Pattern(regexp = "ADMIN|MEMBER") String role) {}
    public record AcceptRequest(@NotBlank String code) {}
    public record MemberView(UUID id, String username, String displayName, String role, String status, OffsetDateTime joinedAt) {}
    public record InvitationView(UUID id, String code, String role, OffsetDateTime expiresAt) {}
    public record MembershipView(UUID tenantId, String role) {}
    private record Invitation(UUID id, UUID tenantId, String role, OffsetDateTime expiresAt) {}
}
