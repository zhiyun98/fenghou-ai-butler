package com.fenghou.platform.auth;

import com.fenghou.platform.agent.BuiltinAgentSeeder;
import com.fenghou.platform.common.ApiException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.UUID;
import org.slf4j.MDC;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AuthService {
    private final JdbcTemplate jdbc;
    private final PasswordEncoder passwords;
    private final TokenService tokens;
    private final LoginRateLimiter loginRateLimiter;
    private final BuiltinAgentSeeder builtinAgents;

    public AuthService(JdbcTemplate jdbc, PasswordEncoder passwords, TokenService tokens, LoginRateLimiter loginRateLimiter,
            BuiltinAgentSeeder builtinAgents) {
        this.jdbc = jdbc; this.passwords = passwords; this.tokens = tokens; this.loginRateLimiter = loginRateLimiter;
        this.builtinAgents = builtinAgents;
    }

    @Transactional
    public AuthResult register(String username, String password, String displayName, String tenantName) {
        String normalized = username.trim().toLowerCase();
        UUID userId = UUID.randomUUID(), tenantId = UUID.randomUUID();
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        try {
            jdbc.update("INSERT INTO platform_user(id,username,password_hash,display_name,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
                    userId, normalized, passwords.encode(password), displayName.trim(), "ACTIVE", now, now);
            jdbc.update("INSERT INTO tenant(id,name,status,created_at,updated_at) VALUES (?,?,?,?,?)",
                    tenantId, tenantName.trim(), "ACTIVE", now, now);
            jdbc.update("INSERT INTO tenant_member(id,tenant_id,user_id,status,created_at,role) VALUES (?,?,?,?,?,?)",
                    UUID.randomUUID(), tenantId, userId, "ACTIVE", now, "OWNER");
        } catch (DataIntegrityViolationException duplicate) {
            throw new ApiException(HttpStatus.CONFLICT, "USERNAME_EXISTS", "用户名已存在");
        }
        // 播种内置智能体。放在 try 之外、同一条事务内：用户名冲突时不该建出孤儿资产，
        // 而播种本身失败会让注册整体回滚 —— 一个「注册成功但一个智能体都没有」的
        // 账户在界面上是空壳，比注册失败更难排查。
        builtinAgents.seed(tenantId, userId);
        audit(tenantId, userId, "AUTH_REGISTER", "SUCCESS");
        return issue(userId, tenantId, normalized, displayName.trim(), "OWNER");
    }

    @Transactional
    public AuthResult login(String username, String password, String clientAddress) {
        String rateKey = clientAddress + ":" + username.trim().toLowerCase();
        loginRateLimiter.check(rateKey);
        Account account;
        try {
            account = jdbc.queryForObject("SELECT u.id,u.username,u.password_hash,u.display_name,m.tenant_id,m.role FROM platform_user u JOIN tenant_member m ON m.user_id=u.id WHERE u.username=? AND u.status='ACTIVE' AND m.status='ACTIVE' ORDER BY m.created_at FETCH FIRST 1 ROW ONLY",
                    (rs, row) -> account(rs), username.trim().toLowerCase());
        } catch (EmptyResultDataAccessException missing) {
            throw invalidCredentials();
        }
        if (!passwords.matches(password, account.passwordHash())) throw invalidCredentials();
        loginRateLimiter.success(rateKey);
        audit(account.tenantId(), account.userId(), "AUTH_LOGIN", "SUCCESS");
        return issue(account.userId(), account.tenantId(), account.username(), account.displayName(), account.role());
    }

    /**
     * 将微信小程序的 openid 映射为风候平台账户。openid 只保存在服务端，
     * 不回传给小程序；首次登录自动创建个人空间，后续登录复用同一账户。
     */
    @Transactional
    public AuthResult loginMiniapp(String openId) {
        String identity = openId == null ? "" : openId.trim();
        if (identity.isBlank() || identity.length() > 128) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_WECHAT_IDENTITY", "微信身份无效");
        }
        try {
            Account account = jdbc.queryForObject("SELECT u.id,u.username,u.password_hash,u.display_name,m.tenant_id,m.role FROM platform_user u JOIN tenant_member m ON m.user_id=u.id WHERE u.wechat_open_id=? AND u.status='ACTIVE' AND m.status='ACTIVE' ORDER BY m.created_at FETCH FIRST 1 ROW ONLY",
                    (rs, row) -> account(rs), identity);
            audit(account.tenantId(), account.userId(), "MINIAPP_LOGIN", "SUCCESS");
            return issue(account.userId(), account.tenantId(), account.username(), account.displayName(), account.role());
        } catch (EmptyResultDataAccessException missing) {
            UUID userId = UUID.randomUUID(), tenantId = UUID.randomUUID();
            OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
            String username = "wx_" + tokens.hash(identity).substring(0, 32);
            String displayName = "微信用户";
            jdbc.update("INSERT INTO platform_user(id,username,password_hash,display_name,wechat_open_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
                    userId, username, passwords.encode(UUID.randomUUID().toString()), displayName, identity, "ACTIVE", now, now);
            jdbc.update("INSERT INTO tenant(id,name,status,created_at,updated_at) VALUES (?,?,?,?,?)",
                    tenantId, displayName + "的空间", "ACTIVE", now, now);
            jdbc.update("INSERT INTO tenant_member(id,tenant_id,user_id,status,created_at,role) VALUES (?,?,?,?,?,?)",
                    UUID.randomUUID(), tenantId, userId, "ACTIVE", now, "OWNER");
            // 小程序首次登录自动建的个人空间同样要有内置智能体 ——
            // 「手机端看到的团队全是空成员」正是这条缝造成的最早症状。
            builtinAgents.seed(tenantId, userId);
            audit(tenantId, userId, "MINIAPP_REGISTER", "SUCCESS");
            return issue(userId, tenantId, username, displayName, "OWNER");
        }
    }

    @Transactional
    public AuthResult refresh(String refreshToken) {
        TokenAccount account;
        try {
            account = jdbc.queryForObject("SELECT r.id,u.id user_id,u.username,u.display_name,r.tenant_id,m.role,r.expires_at FROM refresh_token r JOIN platform_user u ON u.id=r.user_id JOIN tenant_member m ON m.user_id=r.user_id AND m.tenant_id=r.tenant_id WHERE r.token_hash=? AND r.revoked_at IS NULL",
                    (rs, row) -> tokenAccount(rs), tokens.hash(refreshToken));
        } catch (EmptyResultDataAccessException missing) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_REFRESH_TOKEN", "刷新令牌无效");
        }
        if (account.expiresAt().isBefore(Instant.now())) throw new ApiException(HttpStatus.UNAUTHORIZED, "REFRESH_TOKEN_EXPIRED", "刷新令牌已过期");
        jdbc.update("UPDATE refresh_token SET revoked_at=? WHERE id=?", OffsetDateTime.now(ZoneOffset.UTC), account.tokenId());
        return issue(account.userId(), account.tenantId(), account.username(), account.displayName(), account.role());
    }

    @Transactional
    public void logout(String refreshToken) {
        var accounts = jdbc.query("SELECT user_id,tenant_id FROM refresh_token WHERE token_hash=? AND revoked_at IS NULL",
                (rs, row) -> new LogoutAccount(rs.getObject("user_id", UUID.class), rs.getObject("tenant_id", UUID.class)),
                tokens.hash(refreshToken));
        jdbc.update("UPDATE refresh_token SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL",
                OffsetDateTime.now(ZoneOffset.UTC), tokens.hash(refreshToken));
        if (!accounts.isEmpty()) audit(accounts.get(0).tenantId(), accounts.get(0).userId(), "AUTH_LOGOUT", "SUCCESS");
    }

    @Transactional
    public AuthResult switchTenant(UUID userId, UUID tenantId) {
        try {
            Account account = jdbc.queryForObject("SELECT u.id,u.username,u.password_hash,u.display_name,m.tenant_id,m.role FROM platform_user u JOIN tenant_member m ON m.user_id=u.id WHERE u.id=? AND m.tenant_id=? AND u.status='ACTIVE' AND m.status='ACTIVE'",
                    (rs, row) -> account(rs), userId, tenantId);
            audit(tenantId, userId, "TENANT_SWITCH", "SUCCESS");
            return issue(account.userId(), account.tenantId(), account.username(), account.displayName(), account.role());
        } catch (EmptyResultDataAccessException missing) {
            throw new ApiException(HttpStatus.FORBIDDEN, "TENANT_ACCESS_DENIED", "无权访问该空间");
        }
    }

    @Transactional
    public void changePassword(UUID userId, UUID tenantId, String currentPassword, String newPassword) {
        String hash;
        try {
            hash = jdbc.queryForObject("SELECT password_hash FROM platform_user WHERE id=? AND status='ACTIVE'", String.class, userId);
        } catch (EmptyResultDataAccessException missing) {
            throw new ApiException(HttpStatus.NOT_FOUND, "USER_NOT_FOUND", "用户不存在");
        }
        if (!passwords.matches(currentPassword, hash)) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS", "当前密码错误");
        }
        if (passwords.matches(newPassword, hash)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "PASSWORD_UNCHANGED", "新密码不能与当前密码相同");
        }
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        jdbc.update("UPDATE platform_user SET password_hash=?,updated_at=?,version=version+1 WHERE id=?",
                passwords.encode(newPassword), now, userId);
        jdbc.update("UPDATE refresh_token SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL", now, userId);
        audit(tenantId, userId, "PASSWORD_CHANGE", "SUCCESS");
    }

    private AuthResult issue(UUID userId, UUID tenantId, String username, String displayName, String role) {
        String refresh = tokens.newRefreshToken();
        jdbc.update("INSERT INTO refresh_token(id,user_id,tenant_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?,?)",
                UUID.randomUUID(), userId, tenantId, tokens.hash(refresh), OffsetDateTime.ofInstant(tokens.refreshExpiry(), ZoneOffset.UTC), OffsetDateTime.now(ZoneOffset.UTC));
        return new AuthResult(tokens.access(userId, tenantId, role), refresh, "Bearer", 900,
                new UserView(userId, username, displayName), new TenantView(tenantId, role));
    }

    private void audit(UUID tenantId, UUID userId, String action, String result) {
        jdbc.update("INSERT INTO audit_event(id,tenant_id,actor_type,actor_id,action,result,trace_id,occurred_at) VALUES (?,?,?,?,?,?,?,?)",
                UUID.randomUUID(), tenantId, "USER", userId.toString(), action, result, MDC.get("traceId"), OffsetDateTime.now(ZoneOffset.UTC));
    }

    private ApiException invalidCredentials() { return new ApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS", "用户名或密码错误"); }
    private Account account(ResultSet rs) throws SQLException { return new Account(rs.getObject("id", UUID.class), rs.getObject("tenant_id", UUID.class), rs.getString("username"), rs.getString("password_hash"), rs.getString("display_name"), rs.getString("role")); }
    private TokenAccount tokenAccount(ResultSet rs) throws SQLException { return new TokenAccount(rs.getObject("id", UUID.class), rs.getObject("user_id", UUID.class), rs.getObject("tenant_id", UUID.class), rs.getString("username"), rs.getString("display_name"), rs.getString("role"), rs.getObject("expires_at", OffsetDateTime.class).toInstant()); }

    private record Account(UUID userId, UUID tenantId, String username, String passwordHash, String displayName, String role) {}
    private record TokenAccount(UUID tokenId, UUID userId, UUID tenantId, String username, String displayName, String role, Instant expiresAt) {}
    private record LogoutAccount(UUID userId, UUID tenantId) {}
    public record UserView(UUID id, String username, String displayName) {}
    public record TenantView(UUID id, String role) {}
    public record AuthResult(String accessToken, String refreshToken, String tokenType, long expiresInSeconds, UserView user, TenantView tenant) {}
}
