# WebSocket 事件契约

设备通道统一使用 JSON 信封，后续事件 Schema 存放在本目录。

```json
{
  "protocolVersion": 1,
  "eventId": "evt_01J...",
  "type": "device.heartbeat",
  "occurredAt": "2026-09-11T00:00:00Z",
  "traceId": "req_01J...",
  "payload": {}
}
```

规则：

- `eventId` 全局唯一，用于幂等去重。
- 不同协议版本不得静默降级。
- 服务端任务必须携带过期时间、运行 ID 和目标设备 ID。
- 消息正文、工具结果和审计详情不得包含密码或明文凭据。
