# 贡献记录

本文说明哪些能力直接复用了 AnythingLLM，每个实施单元改了什么，哪些改动适合提交给上游，以及相对上游的行为变化和后续工作。
上游固定在 commit `b01447009150507ae0cfd1304e3492fcaf2a92d8`，导入方式见 [upstream/UPSTREAM.md](../upstream/UPSTREAM.md)。架构见 [architecture/architecture.md](architecture/architecture.md)。

## 规模

| 项目 | 数量 |
|---|---|
| 相对上游的改动（`patches/all.patch`） | 177 个文件，新增 23918 行、删除 1277 行；其中 server 103 个、frontend 69 个（含 32 个语言文件）、collector 5 个 |
| 新增数据库迁移 | 5 个：`api_key_user_binding`、`document_index_jobs`、`workspace_allowed_models`、`mcp_credentials_and_workspace_tools`、`tool_call_logs` |
| 新增测试 | jest 335 项（上游基线 2567 项通过，现在 2902 项通过）；e2e 114 项；UI 截图 58 张 |
| 上游之外的项目代码 | `env/`（隔离环境与编排）、`services/mock-llm`、`services/mock-mcp`、`demo/`、`tests/e2e`、`cli/`（官方 CLI 的构建与包装）、`scripts/`（补丁导出与验证） |

## 复用清单：上游已有、原样使用的能力

| 能力 | 上游实现 | 本项目的用法 |
|---|---|---|
| 多用户模式与角色 | users、admin/manager/default 角色、JWT 会话 | 一名管理员、两名普通员工；只用 admin 与 default |
| 工作区与向量隔离 | 工作区成员关系；LanceDB 按工作区 namespace 存储 | 部门 = 工作区；检索前隔离直接依赖 namespace |
| 文档解析 | collector（PDF、TXT 等） | 在此基础上保留原件、记录页码偏移 |
| 切分与向量库 | `TextSplitter`、LanceDB provider | 扩展了偏移记录与新列，没有替换向量库 |
| 模型接入 | `generic-openai`、`litellm` provider | 两个端点各用一个 provider，只靠环境变量配置 |
| 流式聊天与引用界面 | SSE stream-chat、Citation 与 SourcesSidebar 组件 | 在原组件上增加页码、定位原文与墓碑 |
| Agent 框架 | aibitat、`@agent`、原生工具调用、`requestToolApproval` 确认机制 | 确认机制增加"必须显式确认"模式，用于非只读 MCP 工具 |
| MCP 兼容层 | MCPHypervisor、MCPCompatibilityLayer、按调用透传身份（ALS 加 `identityFetch`） | 在同一上下文中注入每用户凭证；按部门过滤工具 |
| 加密 | EncryptionManager | 加密存储每用户工具凭证 |
| 开发者 API 与文档 | `/api/v1` 路由、swagger 生成 | 增加访问分级，重新生成 swagger |
| 官方 CLI | anything-llm-cli v0.0.13（`00fcd859`） | 不改代码，只在隔离环境中构建与包装（`cli/`） |
| i18n | i18next、`translations:normalize`、`translations:verify` | 新增文案写中英文，其余语言用英文回退 |
| 部署 | 上游 Dockerfile | 原样构建，在 compose 中加固配置 |

## 真实缺口：API key 绑定用户（可提交上游）

上游的 `/api/v1` 不知道请求来自哪个用户：任意一个 key 都能读取所有工作区、管理用户与系统设置，key 还以明文存储。U3 在纯净上游上复现了这个缺口（[validation/reproduction.md](validation/reproduction.md)）。U4 至 U6 补上了它：

- key 绑定用户，只存哈希；创建时只显示一次明文；
- `/v1` 全部路由按 authenticated、member、self、admin 分级，默认拒绝；
- 员工可以自助管理本人的 key，管理员可以代发、改绑和吊销；
- 升级前的旧 key 在管理员确认归属之前停用。

这部分在后续单元改动同一批文件之前，就单独导出为 `patches/0001-user-scoped-api-keys.patch`（72 个文件），可以直接应用到上游固定 commit，并通过全部 jest（`scripts/verify-patches.sh patches/0001-user-scoped-api-keys.patch`）。
PR 说明（问题、方案、兼容性、迁移、测试）见 [contributions/upstream-pr-user-scoped-api-keys.md](contributions/upstream-pr-user-scoped-api-keys.md)，界面截图在 `docs/contributions/screenshots/`。正式提交需要英文版本，目前还没有提交。补丁 0001 中的代码注释是英文；工作树里对应的注释后来按 CLAUDE.md 的要求改成了中文（审查 #13），这个冻结的补丁文件没有随之改动。

`patches/all.patch` 是相对上游的全部改动（包含 0001 的内容），用于完整复现本仓库的上游树。后续单元（索引任务、一致性、引用定位、模型白名单、MCP 授权与审计）是为本项目的企业场景设计的，没有拆成独立的上游补丁。

## 各单元的改动

| 单元 | 内容 | 主要文件 |
|---|---|---|
| U1 | 导入上游固定 commit；建立 ckb 隔离 VM 与 devbox；跑通上游基线测试 | `upstream/UPSTREAM.md`、`env/`、`docs/validation/baseline-upstream-tests.md` |
| U2 | mock 模型服务（OpenAI 兼容子集、确定性嵌入、原生工具调用、检查与故障注入接口） | `services/mock-llm/` |
| U3 | 应用栈编排、播种脚本、官方 CLI 构建；复现上游缺口并写成基线红测 | `env/compose.app.yml`、`env/bin/*`、`demo/`、`cli/`、`tests/e2e/00`、`10`、`docs/validation/reproduction.md` |
| U4 | API key 绑定用户：数据层、哈希、升级步骤、鉴权中间件 | `server/models/apiKeys.js`、`server/utils/middleware/validApiKey.js`、`server/utils/boot/upgradeLegacyApiKeys.js`、迁移 `20261127120000_api_key_user_binding` |
| U5 | `/v1` 全路由访问分级与身份传递；路由清单测试；重新生成 swagger | `server/utils/middleware/apiAccess.js`、`server/endpoints/api/**`、`server/utils/chats/openaiCompatible.js` |
| U6 | API key 管理界面与自助发放；导出补丁 0001 与上游 PR 说明 | `server/endpoints/userApiKeys.js`、前端 `pages/GeneralSettings/ApiKeys/**`、`AccountModal`、`patches/0001-*` |
| U7 | 后台索引任务表与进程内 worker；重启恢复 | `server/models/documentIndexJob.js`、`server/utils/DocumentIndexWorker/`、迁移 `20261127130000_document_index_jobs`、`tests/e2e/restart-recovery.sh` |
| U8 | 删除与更新的一致性：活动文档过滤、墓碑、`purge` 改写引用 | `server/utils/helpers/chat/sources.js`、`server/models/workspaceChats.js`、`server/utils/prisma/writeTransaction.js`、`docs/architecture/consistency-policy.md` |
| U9 | 索引进度与文档状态界面：实时进度、重试次数、失败原因、手动重试、上传新版本 | 前端 `Modals/ManageWorkspace/Documents/WorkspaceDirectory/**`、`EmbeddingFileRow`、`EmbeddingProgressContext.jsx` |
| U10 | 原文保留与页码、偏移元数据 | `collector/utils/files/index.js`、`collector/processSingleFile/convert/**`、`server/utils/TextSplitter/index.js`、`server/utils/vectorDbProviders/lance/index.js` |
| U11 | 引用详情、文档查看器、原件下载 | `server/utils/documentAccess.js`、前端 `ChatHistory/Citation/**`、`SourcesSidebar` |
| U12 | 两个模型端点与工作区模型白名单 | `server/utils/helpers/modelSelection.js`、迁移 `20261127140000_workspace_allowed_models`、前端 `WorkspaceModelPicker`、`ChatSettings/AllowedModelsSelection` |
| U13 | mock MCP 工单服务（只读查询、写评论、凭证隔离、故障注入） | `services/mock-mcp/` |
| U14 | MCP 每用户凭证与部门工具授权 | `server/models/userMcpCredential.js`、`server/utils/MCP/access.js`、`server/utils/MCP/redact.js`、`server/endpoints/mcpCredentials.js`、迁移 `20261127150000_*`、前端 `AccountModal` 工具凭证、`AgentConfig/AllowedMcpServers` |
| U15 | 写操作确认、调用审计、工具状态卡、调用记录页、agent WebSocket 握手校验 | `server/utils/MCP/toolCall.js`、`server/models/toolCallLog.js`、`server/endpoints/toolCallLogs.js`、`server/utils/agents/socketAuth.js`、迁移 `20261127160000_tool_call_logs`、前端 `ToolCallStatus`、`ToolApprovalRequest`、`pages/ToolCallLogs` |
| U16 | 完整的演示数据播种、验收矩阵、验收报告与演示路线截图 | `demo/seed.mjs`、`demo/make-docs.py`、`tests/e2e/90-acceptance-matrix.test.mjs`、`docs/validation/acceptance-report.md` |
| U17 | 启动、演示、架构、威胁模型、测试口径与贡献记录文档；导出全量补丁 | `README.md`、`docs/*.md`、`docs/architecture/*.md`、`patches/all.patch` |
| 收尾 | 代码审查修复：确认卡完整展示将要发送的参数（只遮蔽凭证）；工具调用的授权、凭证与确认步骤出错时记为 failed 并审计；索引 worker 遇到意外异常后继续处理队列，任务最终失败时清理目标向量；聊天记录读取在引用校验失败时回退为空；原件下载兼容位于隐藏目录下的存储 | `server/models/toolCallLog.js`、`server/utils/MCP/toolCall.js`、`server/utils/MCP/index.js`、`server/utils/DocumentIndexWorker/index.js`、`server/models/workspaceChats.js`、`server/utils/documentAccess.js` |
| 独立审查修复 | 以基线提交 `b766993` 为基准的独立 spec-code-review（15 个评审角色）确认 13 项发现，修复其中 10 项：索引任务收尾失败后的幂等重试与卡住任务回收；`/v1` 上传与 update-embeddings 返回索引任务并说明异步语义；加载失败提示与创建 API key 防重复提交；app-init 的随机值校验；写锁与工具授权拒绝分支的测试 | `server/utils/DocumentIndexWorker/index.js`、`server/models/documents.js`、`server/endpoints/api/document/index.js`、前端 `IndexJobs`、`AccountModal`、`NewApiKeyModal`、`env/bin/app-init` |
| 审查跟进 | 处理第一轮审查的遗留项：新增的文档生命周期与引用路由拆到独立文件（#1、#2）；`/v1` 新增索引任务重试与模型发现接口；上游树中新增的注释改为简体中文（#13）。第二轮审查之后，重试接口把非数字的任务 id 按任务不存在处理 | `server/endpoints/workspaceDocuments.js`、`server/endpoints/api/workspace/documents.js`、`server/endpoints/api/workspace/models.js`、`server/models/documentIndexJob.js`、`tests/e2e/30-indexing.test.mjs`、`tests/e2e/50-models.test.mjs` |
| v0.1.1 跟进 | `/v1` 增加工具调用记录的读取入口，可见性规则放进模型层，由 Web 与 `/v1` 共用；管理员按用户筛选时传入的 id 不是合法整数时返回空页（此前非数字的 id 会匹配到没有用户的记录，过大的值会报错）；多用户模式下没有调用方时模型层默认不返回任何记录；三个 jest 文件在结束后删除各自的临时存储目录；devbox 镜像写入系统级的 `safe.directory`，容器内的 git 不再需要调用方另带配置 | `server/endpoints/api/toolCallLogs/index.js`、`server/models/toolCallLog.js`、`server/utils/middleware/apiAccess.js`、`server/endpoints/toolCallLogs.js`、`tests/e2e/61-mcp-approval-audit.test.mjs`、`env/devbox/Dockerfile` |

每个单元的验证证据（测试数量、截图）见 [validation/acceptance-report.md](validation/acceptance-report.md) 与 [validation/ui/README.md](validation/ui/README.md)。

## 相对上游的行为变化

升级到本项目的代码后，以下行为与上游不同：

| 方面 | 上游 | 本项目 |
|---|---|---|
| API key | 实例级，明文存储，不代表任何用户 | 绑定用户，只存哈希；升级前的旧 key 停用，直到管理员确认归属 |
| `/v1` 权限（多用户模式） | 任意 key 可访问全部路由 | 按路由分级：非成员 404，管理类 403，未绑定或停用 401 |
| 文档嵌入 | 接口同步嵌入 | 接口立即返回任务 id，由后台 worker 嵌入；状态持久化，失败自动重试 |
| 删除与替换 | 直接删除向量；历史引用仍带原文 | 先改记录再清向量；历史引用变为墓碑；支持"上传新版本"原子替换 |
| 引用 | 无页码；`url` 含服务器绝对路径 | 带 `docId`、页码与偏移；`url` 只保留文件名 |
| 上传的原件 | 解析后删除 | 保留在 `storage/originals/`，可以按权限下载 |
| 聊天页的模型选择器 | 管理员直接修改工作区默认模型 | 成员在白名单内选择本次对话的模型，不写回工作区 |
| MCP 工具 | 所有工作区都能使用全部 MCP 工具 | 部门授权默认拒绝，管理员为部门勾选；`per_user` 服务注入调用者本人的凭证 |
| 非只读工具 | 按技能白名单或"始终允许"自动执行 | 每次都要在 Web 中确认；CLI 与 `/v1` 一律拒绝 |
| Agent WebSocket | 凭一次性 UUID 连接 | 握手必须携带 invocation 所属用户的 JWT |
| 部署配置 | — | 关闭遥测与记忆；固定 `JWT_SECRET`、`SIG_KEY`、`SIG_SALT` |

Web 端的角色校验失败沿用上游，返回 401；部分路由对非成员沿用上游的 400 或"200 + null"。这些都不返回数据，详见验收报告的说明。

## 后续工作

- 把补丁 0001 的 PR 说明译成英文并提交上游；之后可以与上游的 key scopes 提议（#7227）组合。
- 官方 CLI 打印引用（需要向 CLI 上游提交改动）。
- 移动端界面：索引进度、查看器、工具卡片与调用记录页目前只适配桌面端。
- 同一部门内的文档级权限，以及"管理员也受部门约束"的可选模式。
- 速率限制、TLS 部署说明，以及调用记录的保留期限与导出。
- API key 的过期时间与轮换策略。
- 索引 worker 的横向扩展（外部队列）与 LanceDB 预过滤的性能评估。
- 原件保留扩展到 docx 等更多格式，并为它们提供页码或段落定位。
- 接入真实模型后，按 [docs/testing.md](testing.md) 的方法做模型效果评测。
- 翻译仍为英文的上游文案（例如"Workspace not found"提示框、"Thought for …"）。
