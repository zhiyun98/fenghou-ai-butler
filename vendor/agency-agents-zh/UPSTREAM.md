# 上游来源与同步说明

本目录下的角色资料**不是本项目的原创内容**，是开源项目的中文角色库的逐字副本。

| 项 | 值 |
| --- | --- |
| 上游仓库 | [jnMetaCode/agency-agents-zh](https://github.com/jnMetaCode/agency-agents-zh) |
| 固定提交 | `c9000995c38ee2db685cedb8bfe2826fd7e42804` |
| 提交日期 | 2026-10-05T13:05:29Z |
| 同步时间 | 2026-10-07T03:10:59.787Z |
| 许可证 | MIT |
| 版权 | Copyright (c) 2025 Michael Sitarzewski (original English version)；Copyright (c) 2026 jnMetaCode (Chinese translation and localization) |
| 收录条目 | 262 |

## 许可证义务

MIT 许可证要求分发时**保留版权声明与许可证原文**。因此：

- 上游 LICENSE 原文逐字保存在本目录的 `LICENSE`；
- `manifest.json` 记录每个文件的 sha256，可核对「内容有没有被改过」；
- 应用内「角色库」页面展示来源与许可证，`THIRD-PARTY-NOTICES.md` 亦列明。

## 收录口径

**照抄上游 `scripts/lint-agents.sh` 的判定**，不另立一套：

- 收录以下目录**一级**的 `.md`：

  `academic`、`company`、`design`、`engineering`、`finance`、`game-development`、`gis`、`hr`、`legal`、`marketing`、`paid-media`、`product`、`project-management`、`sales`、`security`、`spatial-computing`、`specialized`、`strategy`、`supply-chain`、`support`、`testing`

- 排除上游自己排除的非角色文件：

  `strategy/QUICKSTART.md`、`strategy/EXECUTIVE-BRIEF.md`、`strategy/nexus-strategy.md`

- **不收录子目录**（如 `game-development/unity/`、`strategy/playbooks/`）：
  上游自己的 lint 也跳过它们，跟着它的口径走，同步时不必重新争「哪个算角色」。

## 我们做的改动

1. **剥掉 frontmatter 的 `tools` / `services` 字段。**
   上游有 5 个角色文件带这两个键，值是写给 Claude Code 那类编辑器看的
   （如 `tools: WebFetch, WebSearch, Read, Write, Edit`），**不是**本平台的工具名。
   `app/role-library.cjs` 在解析阶段就丢弃它们，且对外产出的 `tools` 恒为空数组。
   原因：外部角色一旦能带出工具声明，「选个角色」就可能变成「悄悄拿到能力」，
   绕过本项目的两道门（工具授权 → 一次性审批）。
2. **正文原样保留**，包括其中的命令示例与第三方服务链接 ——
   那是原文的举例，我们不执行、也不提供执行入口；界面上明确标注为「外部资料」。

## 怎么重新同步

```bash
node scripts/import-role-library.cjs           # 拉最新 main 并重写本目录
node scripts/import-role-library.cjs --check   # 只校验本地与 manifest 是否一致（不联网）
```

导入脚本会在写入前跑一次内容安检（`app/role-library.cjs` 的 `scanContent`），
命中注入话术 / 越权指令 / 本项目红线则**整个导入失败，一个文件都不写**。
单测 `test/role-library.test.cjs` 亦会对已入库的全部条目再扫一遍。
