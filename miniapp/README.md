# 风候手机助手（微信小程序）

第一阶段采用桌面端远控通道协议：小程序通过 HTTPS 网关或同局域网代理调用 `POST /command`，请求头携带 `x-fenghou-token`，请求体为 `{ "text": "..." }`。

生产环境必须通过 HTTPS 反向代理转发到桌面端，不建议直接暴露局域网端口。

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
