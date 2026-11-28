# Mock MCP 工单服务

仅用于工程测试与演示的 MCP 服务，模拟一个按用户凭证隔离数据的工单系统。它运行在 ckb 隔离网络中，容器名 `mock-mcp`，端口 8090，不向主机暴露。

## 接口

| 路径 | 说明 |
|---|---|
| `POST /mcp` | MCP streamable HTTP（无状态：每个请求独立，不保留会话）。 |
| `GET /healthz` | 健康检查。 |
| `GET /__calls[?tool=名称]` | 收到的每次 MCP 请求：方法（`tools/list` / `tools/call`）、工具名、参数、凭证指纹、凭证对应的用户、透传的身份头。 |
| `DELETE /__calls` | 清空调用记录和评论。 |
| `GET /__comments` | `ticket_comment` 产生的副作用。 |
| `POST /__faults`、`GET /__faults`、`DELETE /__faults` | 故障注入：`{ "failNext": n }` 让接下来 n 次调用返回工具错误；`{ "delayMs": ms }` 延迟每次调用，加上 `"delayNext": k` 时只延迟接下来 k 次。每次 POST 整体替换故障设置；数值必须是非负整数（`delayMs` 不超过 600000），否则返回 400 且不做改动。 |

`/__*` 检查接口都需要请求头 `x-mock-token: <MOCK_TEST_TOKEN>`。调用记录只保存凭证 SHA-256 的前 12 位（凭证指纹），从不保存凭证原文。调用记录与评论各只保留最近 `MOCK_MCP_LOG_SIZE` 条。请求体超过 `MOCK_MAX_BODY_BYTES` 时返回 413，不是 JSON 时返回 400，这两种情况都不会创建 MCP 会话。

## 工具

| 工具 | 类型 | 行为 |
|---|---|---|
| `ticket_lookup` | 只读，`annotations.readOnlyHint = true` | 返回 `Authorization: Bearer <凭证>` 对应用户本人的工单，可按 `status`（open / closed / all）和 `keyword` 过滤。缺少凭证或凭证无效时返回工具错误（`isError`）。 |
| `ticket_comment` | 非只读 | 仅在 `MOCK_MCP_ENABLE_WRITE=1` 时注册。给本人的一张工单追加评论，评论会出现在 `/__comments` 中；给他人工单评论会被拒绝。 |

注意：`readOnlyHint` 只是工具自述。AnythingLLM 判断一个工具是否只读，依据的是服务端配置的 `readOnlyTools` 白名单（见计划 KTD10），不依据这个提示。

## 配置

| 环境变量 | 说明 |
|---|---|
| `MOCK_MCP_CREDENTIALS` | JSON 对象 `{"<凭证>": "<用户>"}`，用户为 `alice` 或 `bob`（数据集见 `server.mjs` 中的 `DATASETS`）。在 compose 中由 `env/ckb.env` 的 `CKB_MCP_TOKEN_ALICE`、`CKB_MCP_TOKEN_BOB` 生成，这两个值由 `env/bin/app-init` 随机生成。 |
| `MOCK_MCP_ENABLE_WRITE` | `1` 时注册 `ticket_comment`。ckb 测试与演示环境默认开启（`CKB_MCP_ENABLE_WRITE`）。 |
| `MOCK_TEST_TOKEN` | 检查接口的测试令牌，与 mock 模型服务共用 `CKB_MOCK_TEST_TOKEN`。 |
| `PORT` | 监听端口，默认 8090。 |
| `MOCK_MCP_LOG_SIZE` | 调用记录与评论各保留的最近条数，默认 500。 |
| `MOCK_MAX_BODY_BYTES` | 请求体上限，默认 1048576（1 MiB）。 |

## 依赖与测试

`@modelcontextprotocol/sdk` 精确钉在 1.24.3，与上游 `server/yarn.lock` 中解析出的版本一致。在 devbox 中，依赖装在命名卷 `mock_mcp_nm` 里（主机上的 `node_modules` 只是挂载点）。

```bash
env/bin/dx bash -lc 'cd services/mock-mcp && npm ci && npm test'
```
