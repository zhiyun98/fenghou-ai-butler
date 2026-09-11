# 风候（Fenghou）

> 面向公开服务的 AI 智能体管家 —— 由云端平台统一治理，桌面执行节点安全完成本机任务。

[![Status](https://img.shields.io/badge/status-v0.3.0--alpha-orange)](#)
[![Stack](https://img.shields.io/badge/stack-Electron%20%2B%20React%20%2B%20TS%20%2B%20Vite-3178c6)](#)
[![License](https://img.shields.io/badge/license-Private-lightgrey)](#)

风候正在从单机桌面应用升级为可对外运营的 AI 智能体管家产品。总体形态为 **Java 平台服务 + Electron 桌面执行节点 + React 管理界面**：账号、租户、设备、策略和审计由平台统一管理；本地文件访问与高风险动作仍由用户授权的桌面节点执行。

当前仓库已经加入平台化底座，但仍处于开发阶段，尚不代表已具备公开商用所需的全部安全、运维与合规能力。

---

## 功能特性

### 已可用（v0.3.0-alpha）

每一项都有自动化断言守着，不只是「写完就算」：

| 模块 | 说明 |
|---|---|
| **对话** | 流式输出、可中途停止、支持 DeepSeek / 通义千问 / 本地 Ollama |
| **资料库** | 授权目录、浏览文件、解析 PDF / Word / Excel 及 40+ 文本格式 |
| **本地检索** | BM25 关键词检索，只把命中片段送进上下文 |
| **受控写入** | 模型只能提议，人确认后才落盘，可撤销 |
| **远控通道** | 手机连同一网络即可给电脑下指令（令牌鉴权） |
| **多会话** | 会话独立、可重命名/删除、关掉应用不丢 |
| **本机账户** | 注册 / 登录 / 改密，不同用户数据互相隔离 |
| **主题 / 字体** | 浅色 / 深色 / 跟随系统，字体可切换 |
| **多模态预留** | 文生图 / 图生图 / 文生视频 / 图生视频 配置入口（接口未接入） |

### 即将做（路线图）

完整路线图见 [开发路线图.md](./开发路线图.md)（视觉版：[开发路线图.html](./开发路线图.html)）。

- **Phase 1** 工具调用 + 动作审批（地基，2–3 周）
- **Phase 2** 我的智能体（产品差异化载体，2 周）
- **Phase 3** 专家协作编排（清单里唯一的真差异化，2–3 周）
- **Phase 4** 定时任务（本地诚实版，1–2 周）
- **Phase 5** 体验与可观测性（穿插，1–2 周）

---

## 技术栈

| 层 | 选型 | 原因 |
|---|---|---|
| 桌面壳 | Electron 44 | 跨平台、文件 / 网络权限模型成熟 |
| UI | React 18 + TypeScript 5 | 组件化、类型安全 |
| 构建 | Vite 6 | 启动快、HMR 稳、与 Electron 配合简单 |
| 打包 | electron-builder 26 | NSIS 安装包、产物签名可控 |
| 渲染引擎 | 内置 Chromium | 不挑用户电脑 |
| 解析 | pdfjs-dist / mammoth / exceljs | 三大办公格式原生支持 |
| 平台服务 | Java 17+ / Spring Boot 3.5 | 统一 API、身份权限、任务治理与审计 |
| 数据层 | PostgreSQL / Redis / Flyway | 业务持久化、短期状态和版本化迁移 |

完整第三方许可声明见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)（95 个组件，已随安装包分发）。

---

## 目录结构

```
ai-butler/
├── app/                       # Electron 主进程 / preload / 后端
│   ├── main.cjs               # 主入口、IPC、smoke 测试、自检
│   ├── preload.cjs            # 暴露 window.fenghou API
│   └── conversations.cjs      # 会话存储后端
├── src/                       # React 渲染进程
│   ├── App.tsx                # 主组件（约 2400 行）
│   ├── AuthScreen.tsx         # 登录 / 注册
│   ├── ChannelPanel.tsx       # 远控通道面板
│   ├── UserDock.tsx           # 左下角用户区
│   ├── SidebarSection.tsx     # 侧边栏分组容器
│   ├── PopMenu.tsx            # Portal 弹层
│   ├── icons.tsx              # 内联 SVG 图标（35+）
│   ├── theme.ts               # 主题切换
│   ├── time.ts                # 时间格式化
│   ├── main.tsx               # React 入口
│   └── styles.css             # 全局样式（含 CSS 变量主题）
├── scripts/                   # 构建 / 启动 / 自检脚本
├── server/                    # Java 平台服务与数据库迁移
├── contracts/                 # OpenAPI 与 WebSocket 事件契约
├── deploy/docker/             # 本地联调容器编排
├── docs/architecture/         # 平台架构决策记录
│   ├── launch.mjs             # 启动入口（含 --smoke 模式）
│   ├── build-release.mjs      # 打包成安装包
│   ├── make_icon.py           # 生成图标
│   └── notices.cjs            # 生成第三方许可声明
├── docs/                      # 界面截图与文档
├── build/                     # electron-builder 资源（图标、安装包背景）
├── dist/                      # vite 产物（不入库）
├── release/                   # 安装包输出（不入库）
├── 开发路线图.html             # 视觉版路线图
├── 开发路线图.md               # GitHub 友好版路线图
├── 发行与分发说明.md           # 装给别人看时的说明
├── THIRD-PARTY-NOTICES.md     # 第三方许可声明（合规必读）
├── electron-builder.yml       # 打包配置
├── vite.config.ts             # Vite 配置
├── tsconfig.json              # TypeScript 配置
└── package.json
```

---

## 快速开始

### 环境要求

- **Node.js ≥ 22**（推荐 22.22.2 / 24.14.1）
- **JDK ≥ 17**（生产镜像使用 JDK 21）
- **Maven ≥ 3.6.3**，或使用 Docker Compose
- **Windows 10/11**（开发期可在 macOS / Linux 运行，但发布产物仅针对 Windows）
- 网络（首次拉依赖与可选的模型 API 调用）

### 安装

```bash
cd ai-butler
npm install
```

### 启动桌面应用（开发模式）

```bash
npm run app:dev
# 或
node scripts/launch.mjs --dev
```

> `--dev` 会以 Vite dev server + Electron 的方式启动，**保留 DevTools、自动刷新**。

### 启动平台服务

先准备 PostgreSQL 和 Redis，并按需复制 `.env.example` 中的配置，然后执行：

```bash
mvn -f server/pom.xml spring-boot:run
```

也可以一次启动平台服务及其依赖：

```bash
docker compose --env-file .env -f deploy/docker/compose.yml up --build
```

桌面端默认连接 `http://127.0.0.1:8080`；联调其他环境时设置 `FENGHOU_SERVER_URL`。平台探活接口为 `GET /api/v1/platform/health`。

### 启动 Web 预览

```bash
npm run dev
# 浏览器打开 http://127.0.0.1:5180
```

> Web 预览**不包含** Electron 能力（文件系统、模型 API 等），主要用于排版与样式调试。

### 打包成安装包

```bash
npm run build           # 先编译
npm run release         # 生成 NSIS 安装包到 release/
```

---

## 自检脚本

风候带一套完整的端到端自检（在 Electron 渲染进程里跑），覆盖：

- UI 结构：侧边栏、菜单、能力卡片、设置面板
- 数据流：会话创建 / 重命名 / 删除、自动命名
- 状态机：选中 / 批量模式、折叠 / 展开
- 设置：模型配置、多模态能力、主题持久化
- 后端：`createConversation` / `removeMany` / 自动命名 / 跨会话隔离

跑全量自检：

```bash
npm run smoke
```

成功输出末尾会有 `assertions: N/N passed`；当前 **63 / 63 全绿**。

附带截图归档：

```bash
node scripts/launch.mjs --smoke --shot=docs/<目录名>
```

---

## 路线图与文档

| 文档 | 说明 |
|---|---|
| [开发路线图.md](./开发路线图.md) | 5 个阶段 + 3 项现在不做的理由 + 时间预期 |
| [开发路线图.html](./开发路线图.html) | 同一份路线图的 HTML 视觉版 |
| [发行与分发说明.md](./发行与分发说明.md) | 安装包怎么用、对方会问什么、你还缺什么 |
| [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) | 95 个开源组件的许可声明（合规必读） |
| `docs/` | 各功能界面截图（浅色 / 深色 / 会话菜单 / 设置 / 新建聊天页） |

---

## 设计取舍

### 为什么是 Electron 而不是 Web

Web 形态意味着数据出机器。资料库场景下用户对「我的文件去哪了」极度敏感 —— 本地跑是产品成立的前提。

### 为什么 BM25 而不是向量检索

向量检索要引入 embedding 模型，要么云端（撞 PIPL 出境条款），要么本地（数百 MB 权重）。当前 BM25 已能做到「只把命中片段送进上下文」这个核心价值。同义改写是体验提升，不是能力缺失。详见路线图第 4 节。

### 为什么「写入」要确认

写入是产品定位的核心差异化（模型能帮你动文件），也是最大的风险源。当前形态是「每次写入都需要人在界面点确认」，不做「记住我的选择」—— 这是路线图 Phase 1 工具调用框架的基础设施。

### 为什么不做企业微信通道

需要企业主体认证 + 自建应用凭据 + 可信 IP / 长连接三样齐备才能真实验证，「看起来完成」没有价值。腾讯企微官方 OpenClaw 插件发布后接入会更省事。详见路线图第 4 节。

---

## 合规与发布

> ⚠️ **本项目目前不适合公开发布到网站供人下载。**
> 给熟人测试 OK，正式对外发布需要：生成式 AI 服务备案 / 算法备案 / 软件备案，且**要求企业主体**。
> 详见 [发行与分发说明.md](./发行与分发说明.md) 第五节。

### 开源署名义务

本项目使用了 95 个第三方开源组件（MIT / Apache-2.0 / BSD 等），许可证要求**保留版权声明与许可证原文**。
该义务已通过 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) 履行，**已随安装包分发**。
**请不要删除这个文件**。

### 三条红线

1. 不能把产品叫作「OpenClaw」，也不能声称与 OpenClaw 官方有合作（MIT 不授权商标）
2. 不能拿他人的代码去申请软著
3. 不要碰个人微信自动化（合规通道只有企业微信官方 API）

---

## 许可

本项目当前以**私有仓库**形式维护，源码不开放对外授权。
如需基于本项目进行二次开发，请联系作者。

---

## 致谢

- 95 个上游开源项目（详见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)）
- 模型生态：DeepSeek、通义千问、Ollama 本地模型
- 设计参考：飞书、Notion、Raycast
