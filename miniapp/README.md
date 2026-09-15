# 风候手机助手（微信小程序）

第一阶段采用桌面端远控通道协议：小程序通过 HTTPS 网关或同局域网代理调用 `POST /command`，请求头携带 `x-fenghou-token`，请求体为 `{ "text": "..." }`。

生产环境必须通过 HTTPS 反向代理转发到桌面端，不建议直接暴露局域网端口。

## 底部导航

底部导航使用**自定义 tabBar**（`app.json` 的 `tabBar.custom = true` + `custom-tab-bar/` 目录），
不是原生 tabBar。两个原因：

1. 原生 tabBar 只能给文字上色，图标必须是成套图片资源；
2. 原生 tabBar 不跟随深色模式 —— `backgroundColor` 是写死的，页面已经切到 `#171923` 了，
   底部却还是一条纯白条，夜间很刺眼。

图标由 `scripts/make_tab_icons.py` 生成（`python scripts/make_tab_icons.py`，输出到
`images/tab/`）。改了设计色或形状后重跑一次即可整体重生成，不要手改图片。

三个约定，改这块之前请先读：

- **每个 tab 页必须在 `onShow` 里同步高亮**。自定义 tabBar 每个 tab 页各持一个组件实例，
  组件自己不知道当前是哪一页。统一走 `tabbar.js` 的 `syncTabBar(this)` —— 下标由
  `page.route` 反查，不要手写数字，否则会「点会话、设备高亮」。
- **必须放在 `onShow` 而不是 `onLoad`**：从别的 tab 切回来不会再走 `onLoad`。
- **tab 页要自己垫底部留白**。自定义 tabBar 是固定定位的覆盖层，不会自动撑开页面；
  现有三个 tab 页在 `.page` 的 `padding` 简写里预留了 `140rpx + 安全区`（底栏 104rpx + 呼吸）。
  这些页面**不能**再加 `safe-bottom` 类 —— 它只留 24rpx，会把留白压回去导致内容被挡住。

图标分浅色/深色两套、各含常规与选中两态，共 12 张，四张同时挂在 DOM 上由 wxss 的媒体查询
切换显示。刻意不用 JS 读系统主题：CSS 立刻生效而 JS 要等一次回调，中间会闪一下旧图标。

以上约定都在 `test/miniapp-tabbar.test.cjs` 里有断言守护（含留白比例、顺序一致性、
图标非空白、页面接线），改动前先跑 `npm run test:desktop`。

## 微信登录接入

小程序调用 `wx.login()` 获取临时 `code`，提交到服务端 `POST /api/v1/miniapp/session`。服务端使用微信 `appid/secret` 换取 `openid`，创建或绑定风候用户，并返回短期 `accessToken`。`appid/secret` 只配置在服务端环境变量中，不写入小程序代码。

## 任务接口

平台模式下使用 `POST /api/v1/tasks` 创建任务。状态与执行事件优先通过 **SSE 推送**获取
（`GET /api/v1/tasks/{taskId}/stream`，由 `api.watchTask` 订阅，`sse.js` 负责分块解码）；
拿不到流时自动回落到轮询 `GET /api/v1/tasks/{taskId}` 与 `/events`（间隔 1.5 秒、最长 120 秒）。
取消使用 `POST /api/v1/tasks/{taskId}/cancel`。

创建任务需要已发布智能体 `agentId`，不能由手机端绕过桌面端的权限和审批策略。
状态终态为 `SUCCEEDED`、`FAILED` 或 `CANCELLED`。事件仅用于展示过程，不能替代桌面端的审批与执行校验。

> 回落是设计的一部分，不是降级容错：微信的 `request` 超时（默认 60 秒）会掐断长连接，
> 旧基础库也可能不支持 `enableChunked`。这两种情况下调用方直接走轮询即可 ——
> **不要**把「订阅中断」当错误提示给用户。

页面信息架构与交互规范见 [手机助手小程序页面设计](../docs/手机助手小程序页面设计.md)。首版按“连接配置 → 最近会话 → 文本会话 → 执行状态 → 设备管理”顺序实现。
