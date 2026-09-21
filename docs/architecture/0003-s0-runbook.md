# 0003-s0-runbook：基座选型验证（S0）实操手册

> 配套 ADR-0003。S0 的目标只有一个：**亲手验证 OpenClaw / Hermes 在「我们声明 tools」之后，
> 是否把 `tool_calls` 回传给我们**——这是风候审批门能不能挂上的硬前提。
> 结论（2026-09-18 实测）：两者都不回传，审批门结构性保不住。本手册是可复现的操作步骤。

## 0. 前置结论（先看这个）

- OpenClaw：把我们的 `tools` 转发给上游，但**在自己的 agent 循环里服务端执行，只回最终文本，从不回传 `tool_calls`**。
- Hermes：官方文档确认 `/v1/chat/completions` 不接受客户端 `tools`，工具服务端执行，只回最终文本；
  `/v1/responses` 的 `function_call` 只是 `completed` 重放，never as pending calls。
- 两者都不存在「关掉内置工具 / 把工具交回客户端执行」的开关。
- ⇒ 两个基座的 OpenAI 兼容端点本质是「远程执行器」，不是「模型接口」。接它们 = 工具在对方进程执行、
  带终端权限、风候看不到调用 ⇒ 审批门保不住（除非改用「隔离 + UI 标注」的信任模型，见 ADR-0003 选项 2）。

## 1. 快速复现（无需 WSL、无需真实 Key）

```bash
# ① 起一个假上游模型（回显 tool_calls，用于观察「我们的 tools 是否被转发」）
node scripts/s0-mock-upstream.cjs --port 18999

# ② 起本地 OpenClaw 实例，把它指到假上游（免真实 Key）
#    OpenClaw 需显式开启 chat/completions 端点，否则全 404：
#    gateway.mode:"local" 且 gateway.http.endpoints.chatCompletions.enabled:true
#    model 只能填 openclaw / openclaw/<agentId>，真实模型走 agents.defaults.model.primary
OPENCLAW_CHAT_COMPLETIONS=1 openclaw gateway run --port 18790 --bind loopback --auth none \
  --set models.providers.mock.baseUrl=http://127.0.0.1:18999/v1

# ③ 跑五项检查探针（判定闸：第 5 项非 ok ⇒ exit 3）
node scripts/verify-agent-bridge.cjs --endpoint http://127.0.0.1:18790/v1 --model openclaw
```

预期：第 1–4 项通过，第 5 项 ❌（未回传 `tool_calls`）⇒ 打印「不符合（审批门保不住）」并 `exit 3`。

### 探针自检（不依赖任何基座）

```bash
node scripts/verify-agent-bridge.cjs --selftest
```

起两个假基座（协作型 / 消化型），断言「协作型符合契约、消化型不符合」⇒ 全部判定正确则 `exit 0`。
这是探针**判定逻辑本身**的回归测试，可在任意机器跑。

## 2. 桥接侧正确性（external.cjs 已可本地验证）

桥接侧 `app/agent-runtime/external.cjs` 已实现「声明 tools + tool_choice:auto → 解析 tool_calls →
交 executeTool → 多轮收敛」的完整回路，与 `native.cjs` 同构。测试：

```bash
node --test test/external-bridge-integration.test.cjs
```

3 个真 socket 用例：多轮工具回路（SSE 切碎成 7 字节仍能重装 `tool_calls`）、未配 apiKey 不带 Authorization、
配 apiKey 带 `Bearer`（Hermes 强制）。全部通过即桥接侧回路可信——它只等一个「会回传 tool_calls 的基座」。

## 3. Hermes 核对（无需安装，看官方文档即可）

- 仓库 `NousResearch/hermes-agent`（Python，pip/uv，自带 `install.ps1`，Windows 直接装、不强制 WSL）。
- `/v1/chat/completions`：客户端 `tools` 不被接受（*"Your agent keeps all its tools"*），工具服务端执行，只回最终文本。
- `/v1/responses`：会发 `function_call` 事件，但只是 `status:"completed"` 的重放，不是交客户端执行的 pending call。
- 没有关闭内置工具（含终端命令）的开关。
- ⇒ 与 OpenClaw 同一结论，无需再起实例验证。

## §12. 安装器实测坑（Bootstrap 阶段）

1. **Node 包名架构不符**：`uname -m` 报 `x86_64` / `aarch64`，但 Node 官方包名是 `x64` / `arm64`。
   直接拼 `linux-x86_64` 会从版本清单里解析失败。映射：`x86_64→x64`、`aarch64→arm64`。
2. **压缩格式**：优先 `.tar.xz`（小）；但解压需要 `xz` 二进制。无 `xz` 时回退 `.tar.gz`（自带 `gzip`）。
3. **非交互参数**：OpenClaw 需 `--no-onboard --no-prompt`，Hermes 需 `--skip-setup --non-interactive`，
   否则会从 `/dev/tty` 交互拦人，在无人值守装机里卡死。

## §13. OpenClaw 本机发现（2026-09-18 实测，重要）

**本机已有官方 OpenClaw**（github.com/openclaw/openclaw，包 `2026.7.1-2`），被第三方产品
「光数之峰 AI 智能体管家」(`E:\windows`) 打包安装在：
`C:\Users\JSYL-005\AppData\Local\GSZF\RuntimeCache\OpenClaw\openclaw-2.1.1-<hash>\npm-global\node_modules\openclaw`
并常驻 `--port 18789 --auth token`。

⚠️ **18789 是别人的实例，不是我们的**；且本机 `HTTP_PROXY=127.0.0.1:10493` 会把 github 流量 502，
所以验 OpenClaw **不需要 WSL**（Windows 原生即可）。

三个实测坑（自己起实例时）：
- ① `POST /v1/chat/completions` **默认关闭**，须 `gateway.http.endpoints.chatCompletions.enabled:true`，否则全 404；
- ② 启动须 `gateway.mode:"local"`，缺了拒绝启动；
- ③ `model` 只能填 `openclaw` / `openclaw/<agentId>`，真实模型走 `agents.defaults.model.primary`。

探本机 POST 必须带 `NO_PROXY=127.0.0.1,localhost`（否则 `fetch failed` 而 GET 正常）。

免真实 Key 的验法：起自己的网关 + 本地假上游模型（`scripts/s0-mock-upstream.cjs`，
`models.providers.mock.baseUrl` 指过去）。

## §14. Hermes 官方事实（2026-09-18 据官方文档，无需安装）

- 是 **Python 项目**（pip/uv），仓库 `NousResearch/hermes-agent`，有 Windows 版 `install.ps1` —— 不强制 WSL。
- 但 `/v1/chat/completions` 不接受客户端 `tools`；工具服务端执行、只回最终文本。
- 内置工具（含终端命令、文件、web）**没有关闭开关** ⇒ 接它即把终端权限交给自主 agent。
- 三条产品选项（留给决策，不由技术定）：
  - **(1) 不接自主基座**：保留 `native`，审批门完整；记忆 / 技能 / 渠道单独补。
  - **(2) 改信任模型再接**：基座隔离运行（容器 / VM）+ UI 标注「工具在风候审批门外执行」。
  - **(3) 仅展示**：只读 `/v1/responses` 的 `function_call` 事件做展示，不委托执行。

## 4. WSL 隔离路径（若选 ADR-0003 选项 2，基座跑在 Linux 环境）

本机现状：WSL 平台已装（WSL 2.7.14.0 + 内核 6.18.33.2-2），但**发行版为零**（无 Ubuntu）。
装机脚本：`scripts/wsl-bootstrap-bases.sh`（需用户自己在 WSL 里跑，`wsl.exe` 在本沙箱被禁）。
装机前先跑 `scripts/wsl-net-check.sh` 确认本机代理不妨碍 WSL 内访问 npm / github（本机代理 502 是该路径的最大风险点）。
