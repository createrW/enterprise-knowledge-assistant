# 架构说明

本项目以 AnythingLLM（固定 commit `b0144700`，`v1.20.0-32`）为底座，构建一个企业内部的多模型知识助手。选型理由见 [ADR-0001](adr-0001-base-selection.md)。
上游代码原样导入 `upstream/anything-llm/` 后原地修改，相对上游的全部改动可以用 `scripts/export-patches.sh` 导出为补丁。哪些能力是复用的、哪些是新增的，见 [docs/contributions.md](../contributions.md)。

核心思路只有一句：部门就是工作区。检索、模型上下文、引用、原件、模型选择和工具授权，都以"当前用户是不是该工作区的成员"为前提。Web 会话（JWT）和开发者 API / 官方 CLI（绑定用户的 API key）解析出同一个用户，所以两个通道的权限一致。

## 运行拓扑

所有组件都运行在专属的 Colima VM `ckb` 中，主机只开放 `127.0.0.1:13001`。

```mermaid
flowchart TB
  subgraph host[主机]
    browser[浏览器]
    term[终端：官方 CLI 包装 cli/any]
  end
  subgraph vm[ckb VM · docker 网络 ckb-net]
    subgraph app[anythingllm 容器 · 127.0.0.1:13001]
      fe[前端静态资源]
      srv[server：Web API、/api/v1、agent WebSocket]
      worker[索引 worker（进程内单线程）]
      col[collector：解析 PDF/TXT，保留原件]
      db[(SQLite：用户、工作区、key、任务、凭证、审计)]
      lance[(LanceDB：namespace = 工作区；chunk 带 docId、page、偏移)]
      store[(storage：documents、originals、vector-cache)]
    end
    mla[mock-llm-a：端点 A（generic-openai）+ 嵌入]
    mlb[mock-llm-b：端点 B（litellm）]
    mcp[mock-mcp：工单服务（ticket_lookup 只读，ticket_comment 写）]
    devbox[devbox：e2e、官方 CLI、播种]
  end
  browser --> fe --> srv
  term --> devbox
  devbox -->|/api/v1 + 用户 key| srv
  srv --> col --> store
  srv -->|入队| worker --> lance
  worker -->|嵌入| mla
  srv --> lance
  srv --> db
  srv -->|聊天：按白名单选择端点| mla
  srv -->|聊天| mlb
  srv -->|工具调用 + 调用者本人的凭证| mcp
```

部署加固（KTD2）：`NODE_ENV=production`；`JWT_SECRET`、`SIG_KEY`、`SIG_SALT` 固定在一次性生成的 `env/app.env` 中，所以容器重建后已加密的凭证仍能解密；关闭遥测；关闭记忆（`memory_enabled=false`），因为全局记忆会把一个部门的信息带进另一个部门的上下文；collector 与 mock 服务都不对外发布端口。

## 身份与访问

| 通道 | 凭据 | 解析出的身份 |
|---|---|---|
| Web | 登录得到的 JWT（`Authorization: Bearer`） | `validatedRequest` 校验 JWT，并查出未停用的用户 |
| 开发者 API `/api/v1`、官方 CLI | 绑定用户的 API key | `validApiKey` 只比对哈希；key 必须绑定一个未停用的用户，旧 key 须经管理员确认归属 |
| Agent WebSocket | 握手时经 `Sec-WebSocket-Protocol` 传入 JWT | `AgentHandler.init()` 校验 JWT 的用户与 invocation 的用户一致 |

`/v1` 的每条路由都声明一个访问级别（KTD5）。路由清单测试（`routeAccessInventory.test.js`）保证没有遗漏：

```mermaid
flowchart TB
  req[请求 /api/v1/...] --> key{key 有效?}
  key -->|未知或已吊销| r403[403]
  key -->|是| bound{绑定了未停用的用户，且不是未确认的旧 key?}
  bound -->|否| r401[401]
  bound -->|是| cls{路由访问级别}
  cls -->|authenticated（/v1/auth）| ok[执行]
  cls -->|admin| isadmin{管理员?}
  isadmin -->|否| r403b[403]
  isadmin -->|是| ok
  cls -->|member| mem{getWithUser 能取到该工作区?}
  mem -->|否| r404[404：与不存在无法区分]
  mem -->|是| ok
  cls -->|self| own{资源属于该用户?}
  own -->|否| r404
  own -->|是| ok
```

唯一的例外是 `/v1/system/env-dump`：它不接收输入、不返回内容，按上游原样保持公开，在策略表中登记为显式豁免。

## 权限强制点

| 资源 | Web（JWT） | `/v1` 与 CLI（用户 key） | 强制位置（代码） |
|---|---|---|---|
| 工作区、检索与聊天 | `Workspace.getWithUser` 成员校验 | `apiAccess` 的 member 级别，同样经 `getWithUser` | 向量查询之前完成：`utils/chats/stream.js`、`apiChatHandler.js`、`openaiCompatible.js`；namespace = 工作区 |
| 模型上下文 | 只保留活动文档的 chunk（`docId` 过滤），回填同样过滤 | 同左 | `utils/helpers/chat/sources.js`、`fillSourceWindow` |
| 引用与历史 | 非活动文档的引用一律转成墓碑 `{docId, title, deleted: true}` | 同左 | `WorkspaceChats` 的读取方法，以及 `sources.js` |
| 文档内容与原件 | `canAccessDocument`：成员 + 文档处于活动状态，否则统一 404 | 同左 | `utils/documentAccess.js`；`endpoints/workspaceDocuments.js`、`endpoints/api/workspace/documents.js` |
| 模型选择 | `pickModelOrReject`：选择必须在白名单内，否则 403 并附允许列表 | 同左 | `utils/helpers/modelSelection.js`；选择只作用于本次请求，不写回工作区 |
| 管理类操作 | 角色中间件 `flexUserRoleValid` | `apiAccess` 的 admin 级别 | 路由级 |
| 索引任务 | 成员可以看到任务状态，但看不到错误详情；只有管理员能重试与替换 | 同左 | `endpoints/workspaceDocuments.js`、`endpoints/api/workspace/documents.js`、`models/documentIndexJob.js` |
| Agent 会话 | 握手 JWT 必须属于 invocation 的用户，否则在挂接任何监听之前以 4401 关闭 | 不经 WebSocket（`/v1` 使用临时 agent） | `utils/agents/socketAuth.js`，由 `AgentHandler.init()` 调用 |
| MCP 工具 | 部门白名单过滤工具；每次调用复核成员关系与白名单；注入调用者本人的凭证；非只读工具必须经确认 | 同左；非只读工具一律拒绝（`approval_required`） | `utils/MCP/index.js`、`utils/MCP/access.js`、`utils/MCP/toolCall.js` |
| 工具凭证 | 只写不回显；管理员只能看到"是否已配置" | 不开放 | `endpoints/mcpCredentials.js`、`models/userMcpCredential.js`（EncryptionManager 加密） |
| 调用记录 | 员工只能看本人的记录，管理员看全部 | 同左（`GET /v1/tool-call-logs`）；查询里的 `userId` 对非管理员无效 | 可见性规则在 `models/toolCallLog.js` 的 `listVisibleTo`，Web 与 `/v1` 共用；`endpoints/toolCallLogs.js`、`endpoints/api/toolCallLogs/index.js` |

## 文档生命周期

文档的嵌入、替换与清理全部经过持久化任务表 `document_index_jobs` 和进程内单线程 worker（KTD6）。
接口立即返回任务 id；前端经 SSE 收到实时进度，刷新页面后再从任务表读取状态。

```mermaid
stateDiagram-v2
  [*] --> queued: 入队（embed / replace / purge）
  queued --> processing: worker 领取
  processing --> succeeded: 嵌入成功
  processing --> queued: 可重试的失败且未达上限（退避 10s→60s）
  processing --> failed: 不可重试，或达到上限（默认 3 次）
  processing --> queued: 启动时恢复 / 单次尝试超时
  failed --> queued: 管理员手动重试
  queued --> cancelled: 排队期间文档被移除或替换
  processing --> cancelled: 处理中文档被移除（写入记录前放弃）
```

每次尝试开始前，worker 会按预先固定的 `targetDocId` 清掉上一次尝试可能写入的 chunk，因此重试和重启都不会留下重复或孤儿 chunk。
删除与替换的一致性：哪些文档"活着"只看 SQLite，读取侧一律按活动文档过滤，所以删除或替换请求一完成，检索、上下文和引用就反映新状态；物理清理由 `purge` 任务完成，最终一致。完整策略见 [consistency-policy.md](consistency-policy.md)。

## 引用定位

- collector 把上传的原件复制到 `storage/originals/<docId>.<ext>`。PDF 还会记录每一页在拼接正文中的起始偏移（`pageOffsets`）。
- 切分时记录每个 chunk 的 `chunkStart`、`chunkEnd`，以及起始页 `page`，写入 LanceDB 的同名列。
- sources 透出 `docId`、`page`、`chunkStart`、`chunkEnd`，并去掉 `url` 中的服务器路径。
- 内容接口返回该页（跨页时为起止各页）的文本，以及需要高亮的区间；TXT 返回 chunk 前后各 600 字的窗口。原件接口以附件方式返回，带 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox` 和 `no-store`。

## 两个模型端点与白名单

- 端点 A 用 `generic-openai` provider 指向 mock-llm-a，端点 B 用 `litellm` provider 指向 mock-llm-b，都只通过环境变量配置，不改 provider 代码。
- 工作区的 `allowedModels` 是 `{provider, model}` 列表。为空时只能用工作区默认模型；非空时必须包含默认模型，保存时校验。
- 聊天请求可以携带 `model`。服务端按白名单校验，选择只影响本次请求。选择失效时返回 403 和当前允许的列表，前端据此回退到默认模型并提示用户。

## MCP 工具调用

在上游 MCP 兼容层与身份透传（ALS 加 `identityFetch`）的基础上，增加部门授权、每用户凭证、写操作确认与审计（KTD10）。

```mermaid
sequenceDiagram
  participant U as 员工（Web agent / CLI / v1）
  participant S as server（toolCall.js）
  participant DB as SQLite
  participant M as mock-mcp
  U->>S: 模型决定调用 tickets-ticket_comment
  S->>DB: 复核：工作区仍授权 tickets？用户仍是成员且未停用？
  alt 未授权
    S->>DB: 记录 denied
  else 缺少本人凭证
    S->>DB: 记录 credential_missing（请求不发出）
  else 非只读工具
    alt Web 会话
      S->>U: 状态卡"待确认" + 确认卡（无"始终允许"）
      U-->>S: 批准 / 拒绝 / 超时（120 秒）
    else /v1 或 CLI
      S->>DB: 记录 approval_required（请求不发出）
    end
  end
  S->>M: callTool（在 ALS 上下文中注入 Authorization: Bearer 本人凭证）
  M-->>S: 结果、错误或超时
  S->>DB: 记录 succeeded（approved 标记）/ failed / timeout，含耗时、脱敏参数、结果预览
  S-->>U: 状态卡与工具结果
```

- 只读判定以服务端配置的 `readOnlyTools` 为准，MCP 自带的 annotations 只作为界面提示。
- 确认卡完整展示将要发送的参数，只遮蔽凭证，不截断，让员工看清自己批准的内容。
- 审计记录的参数与结果预览都经过脱敏：按键名遮蔽 token、secret、password、authorization 等，并按凭证样式遮蔽自由文本中的 `Bearer …`、`token=…`；过长的内容会被截断。
- `per_user` 模式只支持 HTTP 类传输，因为 stdio 无法逐次注入凭证。

## 能力与代码位置

| 能力 | 主要文件（相对 `upstream/anything-llm/`） |
|---|---|
| API key 绑定用户、哈希存储与升级 | `server/models/apiKeys.js`、`server/utils/middleware/validApiKey.js`、`server/utils/boot/upgradeLegacyApiKeys.js`、迁移 `20261127120000_api_key_user_binding` |
| `/v1` 访问分级 | `server/utils/middleware/apiAccess.js`，以及 `server/endpoints/api/**` 各路由 |
| 自助 key 管理 | `server/endpoints/userApiKeys.js`；前端 `pages/GeneralSettings/ApiKeys`、`components/UserMenu/AccountModal` |
| 索引任务与 worker | `server/models/documentIndexJob.js`、`server/utils/DocumentIndexWorker/`、迁移 `20261127130000_document_index_jobs` |
| 一致性与墓碑 | `server/utils/helpers/chat/sources.js`、`server/models/workspaceChats.js`、`server/utils/prisma/writeTransaction.js` |
| 原件与偏移 | `collector/utils/files/index.js`、`collector/processSingleFile/convert/asPDF/index.js`、`server/utils/TextSplitter/index.js`、`server/utils/vectorDbProviders/lance/index.js` |
| 文档内容与原件接口、索引任务与替换接口 | `server/utils/documentAccess.js`、`server/endpoints/workspaceDocuments.js`（Web）、`server/endpoints/api/workspace/documents.js`（`/v1`）；前端 `ChatHistory/Citation/DocumentViewerModal.jsx` |
| 模型白名单 | `server/utils/helpers/modelSelection.js`、`server/endpoints/api/workspace/models.js`（`/v1` 的模型发现）、迁移 `20261127140000_workspace_allowed_models`；前端 `WorkspaceModelPicker`、`ChatSettings/AllowedModelsSelection` |
| MCP 授权与凭证 | `server/utils/MCP/access.js`、`server/models/userMcpCredential.js`、`server/endpoints/mcpCredentials.js`、迁移 `20261127150000_mcp_credentials_and_workspace_tools` |
| 工具调用、确认与审计 | `server/utils/MCP/toolCall.js`、`server/models/toolCallLog.js`、`server/endpoints/toolCallLogs.js`、`server/endpoints/api/toolCallLogs/index.js`（`/v1` 读取）、迁移 `20261127160000_tool_call_logs`；前端 `ChatHistory/ToolCallStatus`、`ChatHistory/ToolApprovalRequest`、`pages/ToolCallLogs` |
| WebSocket 握手 | `server/utils/agents/socketAuth.js`、`server/utils/agents/index.js`、`server/endpoints/agentWebsocket.js`；前端 `utils/chat/agent.js` |

项目自有的组件位于上游树之外：`services/mock-llm`、`services/mock-mcp`（mock 服务），`env/`（隔离环境与应用编排），`demo/`（演示数据），`tests/e2e`（端到端测试），`cli/`（官方 CLI 的构建与包装）。

## 相关文档

- [consistency-policy.md](consistency-policy.md)：更新与删除的一致性策略
- [threat-model.md](threat-model.md)：威胁模型与残余风险
- [ADR-0001](adr-0001-base-selection.md)：底座选型
- [docs/testing.md](../testing.md)：测试分层与口径
