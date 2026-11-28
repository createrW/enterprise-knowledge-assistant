# mock-llm：OpenAI 兼容的确定性 mock 模型服务

在没有真实模型的情况下，为 AnythingLLM 提供两个可配置的模型端点和一个嵌入端点，用于复现、演示和工程测试。

**它不评估模型效果。** 回答由固定规则生成：回显问题，并列出模型实际收到的上下文中出现了哪些暗号标记（形如 `RD-7731`）。测试据此断言"哪些内容进入了模型上下文"，而不是断言回答质量。模型效果评测的口径见 `docs/testing.md`。

## 接口

| 接口 | 说明 |
|---|---|
| `GET /v1/models` | 列出聊天模型与嵌入模型 |
| `POST /v1/chat/completions` | 流式（SSE，以 `[DONE]` 结束）与非流式；请求带 `tools` 且最后一条用户消息命中触发词时，返回原生 `tool_calls`；收到 `role: "tool"` 结果后总结结果 |
| `POST /v1/embeddings` | 确定性哈希词袋向量，维度固定；支持 `encoding_format: "base64"`（openai-node 的默认请求格式） |
| `GET /health` | 健康检查 |

同一路由也接受不带 `/v1` 前缀的写法，以兼容 base path 配置不同的 provider。未知的聊天模型返回 404，便于发现路由配错。

## 测试接口

仅当设置了 `MOCK_TEST_TOKEN` 时存在，请求需带 `x-mock-token` 头，令牌错误返回 401。它们只在 ckb 内网可达，不对主机发布。

| 接口 | 说明 |
|---|---|
| `GET /__log?contains=<文本>&limit=<n>` | 最近的请求记录（含完整 messages），可按文本过滤 |
| `POST /__faults` | `{"target": "chat" | "embeddings", "failNext": n, "delayMs": m, "delayNext": k, "status": 500, "match": "文本"}` 注入失败或延迟，只更新给出的字段；设置 `match` 时只影响请求体中包含该文本的请求。`delayNext` 大于 0 时只延迟接下来 k 次请求，用完自动停止；为 0 或只给 `delayMs` 时延迟持续到清除。数值必须是非负整数（`status` 限 400–599，`delayMs` 不超过 600000），否则返回 400 且不做任何改动 |
| `GET /__faults` | 当前的故障设置 |
| `DELETE /__faults` | 清除所有故障 |

故障是进程内的全局状态，会影响之后所有的请求。e2e 用 `tests/e2e/lib/client.mjs` 的 `withMockFaults` 注入，结束时无论成败都会清除，清除失败会报错。

## 配置

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `MOCK_INSTANCE` | `llm` | 实例名，出现在回答前缀中 |
| `MOCK_MODELS` | `mock-model` | 逗号分隔的聊天模型列表 |
| `MOCK_EMBED_MODEL` | `ckb-embed` | 嵌入模型名 |
| `MOCK_EMBED_DIM` | `384` | 向量维度 |
| `MOCK_PORT` | `8080` | 监听端口 |
| `MOCK_API_KEY` | 无 | 设置后要求 `Authorization: Bearer <key>` |
| `MOCK_TEST_TOKEN` | 无 | 设置后启用测试接口 |
| `MOCK_TOOL_TRIGGERS` | 见 `server.mjs` | 触发词到工具名后缀的 JSON 映射 |
| `MOCK_LOG_SIZE` | `200` | `/__log` 保留的最近请求条数 |
| `MOCK_MAX_BODY_BYTES` | `10485760`（10 MiB） | 请求体上限，超过返回 413（`error.type` 为 `request_too_large`） |

请求体先按字节收集、最后整体按 UTF-8 解码，跨数据块边界的中文字符不会被拆坏。

## 测试

```bash
env/bin/dx bash -lc 'cd services/mock-llm && npm test'
```
