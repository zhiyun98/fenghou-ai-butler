-- 团队定义（联合会话）落成**平台权威数据**。
--
-- 背景：桌面端 `app/teams.cjs` 已经有一套团队配置，但只存在本机
-- （`%APPDATA%\风候\`）。ADR-0001 定的是「服务端是账户、租户、权限、
-- 智能体版本、运行、审批和审计的权威数据源」，而团队定义此前**没有服务端实现**
-- —— 同一支团队在桌面端和手机端会各存一份，改了一边另一边不知道。
-- 本迁移把团队的**定义**上收到服务端；团队**怎么跑**仍然在桌面端进程内
-- （编排跑在本机 ⇒ 工具调用看得见 ⇒ 审批门保得住，这是设计选择）。

CREATE TABLE team_definition (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenant(id),
    owner_user_id UUID NOT NULL REFERENCES platform_user(id),
    name VARCHAR(40) NOT NULL,
    description VARCHAR(200) NOT NULL,
    summary_strategy VARCHAR(16) NOT NULL,
    -- 🔴 预算**非空且有区间**，这是结构性的红线而不是校验层的约定：
    --    「不设上限」这个状态在表结构里根本不存在。
    --    N 个成员 = N 倍 token，是乘数级成本，不是一个可以省略的字段。
    token_budget INTEGER NOT NULL,
    status VARCHAR(32) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL,
    version BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT ck_team_budget_range CHECK (token_budget >= 4000 AND token_budget <= 400000),
    CONSTRAINT ck_team_strategy CHECK (summary_strategy IN ('chair', 'none')),
    CONSTRAINT ck_team_status CHECK (status IN ('ACTIVE', 'ARCHIVED'))
);

CREATE TABLE team_member (
    id UUID PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenant(id),
    team_id UUID NOT NULL REFERENCES team_definition(id),
    -- 成员必须是真实存在的智能体（同租户），不能是自由文本名字 ——
    -- 否则「解析不到成员就悄悄少跑一个」会变成静默错误。
    agent_id UUID NOT NULL REFERENCES agent_asset(id),
    position INTEGER NOT NULL,
    -- 同一个智能体在一支团队里只允许出现一次：重复成员会拿到两份几乎相同的
    -- 意见，白花钱还挤占别人的位置（与桌面端 normalizeTeam 的去重规则一致）。
    UNIQUE (team_id, agent_id),
    -- 顺序是语义的一部分（谁先发言 / 谁看谁的输出），所以 position 唯一。
    UNIQUE (team_id, position)
);

CREATE INDEX idx_team_tenant_status ON team_definition(tenant_id, status, updated_at DESC);
CREATE INDEX idx_team_member_team ON team_member(team_id, position);
