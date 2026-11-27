# ADR-0001：底座选型（spec-pov 裁决）

- 日期：2026-11-27
- 状态：已采纳
- 产生方式：`spec-pov`（Tier 2，单向但有界），证据来自固定 SHA 的静态代码阅读 + 上游 issue/PR 查询；尚无运行验证（运行验证由实施计划的"复现上游"单元承担）

## 结论

**采用 AnythingLLM（Adopt）**，固定版本：

| 组件 | 仓库 | 固定 commit | 对应版本 |
|---|---|---|---|
| 底座 | `Mintplex-Labs/anything-llm` | `b01447009150507ae0cfd1304e3492fcaf2a92d8`（2026-11-24） | `v1.20.0` 之后第 32 个提交 |
| 官方 CLI | `Mintplex-Labs/anything-llm-cli` | `00fcd8592c47e6ee56c71c8afdfb92aad56f7a11` | `v0.0.13` |

**选定的真实缺口（完整增量）**：开发者 API Key 绑定用户，所有 `/v1` 路由复用 Web 端的工作区成员校验。上游 issue [#6661](https://github.com/Mintplex-Labs/anything-llm/issues/6661)（User-scoped API keys）在 2026-11-27 仍为 open；PR [#7227](https://github.com/Mintplex-Labs/anything-llm/pull/7227) 只给 key 加 scopes/workspaceIds，未合入，也不绑定用户。该缺口修好后，官方 CLI 无需改动即可以普通用户身份运行，Web 与 CLI 权限一致。

## 问题框定

- 主题：为"企业内部多模型知识助手" MVP 选择开源底座
- 意图：在有界候选集中选择（项目内无现有实现）
- 冻结的选项集：AnythingLLM、LibreChat、Onyx、全部否决（自研已被需求排除）
- 可逆性：Tier 2——底座决定整体架构，切换等于重写；权限与许可类结论按安全级别要求代码证据

## 项目侧事实（project floor）

- 仓库为空，只有隔离环境定义（`env/`），无现有实现
- 专属 VM：4 vCPU、总内存约 4.9 GB（可用约 4.5 GB）、**无 swap**、磁盘剩余 55 GB（`env/bin/dx free -m`，2026-11-27）
- 主机 16 GB，同时另有约 6 GiB 的其他 VM 在运行；按隔离要求不能挤占其他环境，因此专属 VM 无法扩到 10 GB 以上
- 无真实模型 key，模型端点使用 OpenAI 兼容 mock

## 证据矩阵（核查后状态）

状态：✅ 开源版可用 · 🟡 部分 · ❌ 缺失 · 💰 属于 EE/付费档。证据路径相对各仓库根目录，基于上表固定 SHA。

| 维度 | AnythingLLM | LibreChat | Onyx |
|---|---|---|---|
| 用户/角色/部门 | 🟡 admin/manager/default；无部门实体，用工作区映射；manager 为全局角色（`server/models/workspace.js:294-310`） | ✅ ADMIN/USER + 本地 Group 作为 ACL 主体（`packages/data-schemas/src/schema/group.ts:5-45`） | 💰 组 CRUD 仅在 `backend/ee`，且被 BUSINESS 档门控（`backend/ee/onyx/configs/license_enforcement_config.py:73-95`） |
| 检索前过滤 | ✅ 结构性：按 `namespace=workspace.slug` 查询，访问前过 `getWithUser`（`server/utils/chats/stream.js:196-197`，`server/utils/vectorDbProviders/lance/index.js:429-442`，`server/utils/middleware/validWorkspace.js:6-20`） | 🟡 按 Agent 挂载 + VIEW 过滤；无 agentId 时 fail-open；rag_api 的 entity_id 由调用方断言（`api/server/services/Files/permissions.js:162-204`，rag_api `app/scope.py:55-79`） | 🟡 OpenSearch bool filter 随查询下发；但 CE 的文档 ACL 写死 `user_groups=[]`（`backend/onyx/access/access.py:96-120`） |
| 原文下载/预览 | ❌ 原件处理后即被删除，无下载端点；也无未受保护的静态路径（`collector/processSingleFile/index.js:74`，`server/index.js:141-149`） | ✅ `fileAccess` 中间件，异常 fail closed；多 Agent 挂载时取并集（`packages/api/src/files/access.ts:34-106`） | ✅ `/chat/file/{id}` 镜像检索期 ACL（`backend/onyx/access/access.py:258-305`） |
| 引用 | 🟡 chunk 文本 + score，无页码；快照存于聊天记录（`server/utils/vectorDbProviders/lance/index.js:513-527`） | 🟡 有页码，无偏移（`packages/api/src/files/rag/search.ts:120-140`） | 🟡 chunk 级字段，无页码（`backend/onyx/db/models.py:4334-4372`） |
| 删除后已存引用 | ❌ 不清理，且含文本片段（`server/models/documents.js:251-275`） | ❌ 未发现处理（`packages/api/src/files/deletion.ts`） | ❌ 不清理，但只存元数据（`backend/onyx/db/chat.py:2705-2729`） |
| 索引生命周期 | 🟡 进度只有内存 SSE；无持久状态、无重试、无替换语义（`server/utils/EmbeddingWorkerManager.js:4-12`） | 🟡 只有 `embedded` 布尔值；同步嵌入；无重试（`packages/api/src/files/rag/upload.ts:77-100`） | ✅ Celery + `index_attempt` 状态机 + checkpoint 重试（`backend/onyx/db/enums.py:47-77`） |
| 多模型端点 | 🟡 多种 provider 可并存，但每种只有一份全局配置；模型按工作区设定，普通用户不能选（`server/utils/AiProviders/genericOpenAi/index.js:26-42`） | ✅ 多个自定义端点；按 role/group/user 的配置覆盖层 + `enforce`（`api/server/middleware/buildEndpointOption.js:92-140`） | 🟡 多 provider；按组限制需 EE 组（`backend/onyx/db/llm.py:142-190`） |
| MCP 每用户凭证 | 🟡 全局配置，只透传身份（forwardIdentity）（`server/utils/MCP/identity.js:1-50`） | ✅ `customUserVars`/OAuth，按用户建连（`packages/api/src/mcp/UserConnectionManager.ts`） | ✅ PER_USER + 加密 `integration_connection`；工具清单取自管理员（上游 #17590）（`backend/onyx/db/models.py:6525-6560`） |
| 工具调用记录/写确认 | ❌ 调用无持久记录；审批机制未接入 MCP（`server/utils/MCP/index.js:132-170`） | 🟡 有 toolApproval；调用记录字段不全 | ✅ ToolCall 表 + ALWAYS/ASK/DENY 审批 |
| CLI 与身份 | 🟡 官方 CLI 存在，但用实例级 key，绕过工作区隔离（`anything-llm-cli/src/sdk.ts:57`） | ❌ 无官方 CLI；Remote Agents API 的 annotations 恒为空，审批需 JWT（`packages/api/src/agents/responses/handlers.ts:262`） | ✅ 官方 Go CLI + 绑定用户的 PAT（`cli/internal/api/client.go:87`） |
| API 鉴权一致性 | ❌ `validApiKey` 只校验 key 存在，不设置用户；`/v1/workspace` 用 `Workspace.get` 无用户过滤（`server/utils/middleware/validApiKey.js:4-27`，`server/endpoints/api/workspace/index.js:250` 等 9 处） | ✅ API key 绑定用户并沿用其 ACL | ✅ PAT 与 Web 走同一 `require_permission` 链 |
| 许可 | ✅ MIT，无 EE 目录 | ✅ MIT（admin-panel 为独立 AGPL 仓库，非必需） | 💰 MIT + `ee/` 目录为 Onyx Enterprise License，付费功能按档位门控 |
| 部署体积 | ✅ 单容器（server+collector+SQLite+嵌入式 LanceDB），官方最低 2 GB（`docker/HOW_TO_USE_DOCKER.md:9-10`） | 🟡 Node + MongoDB + pgvector + rag_api（+可选 Meilisearch），运行时估约 2.5–3 GB，源码构建峰值不确定 | ❌ 官方最低 10 GB；OpenSearch 默认堆 2g；去掉 model server 在代码上可行但未实测 |

## 各选项处置

- **AnythingLLM — 采用**。部门隔离可以直接用工作区 namespace 实现，属于结构性的检索前过滤；有官方 CLI；MIT、无付费墙；资源占用适配无 swap 的 4.8 GiB VM；代码库是单一 JS，迭代快。缺口都属于"功能缺失"，而非许可限制，且最关键的缺口有上游 issue 佐证。
- **LibreChat — 否决（可行但次优）**。MCP 每用户凭证和多端点能力最强，也有带 ACL 的下载。否决的决定性因素有四：部门知识库只能靠"每部门一个 Agent + ACL"的约定，上传默认归个人，多 Agent 挂载时权限取并集；无 CLI，Remote Agents API 不返回引用，审批需要 JWT；索引生命周期同样缺失，且要同时改 TS monorepo 和 Python rag_api 两个代码库；源码构建在无 swap VM 中能否完成不确定。
- **Onyx — 否决（本项目约束下）**。能力最完整（索引状态机、PAT CLI、MCP 审批），但硬约束有两条不满足：部门组 ACL 属于 EE/BUSINESS 档（CE 文档 ACL 只有用户邮箱 + public）；官方最低 10 GB 内存，与项目 VM 不符。
- **全部否决 / 自研 — 框架拒绝**：需求明确要求复用、不重造轮子。

## 采纳条件

1. 部门 = 工作区；MVP 只使用 admin 与 default 角色（manager 是全局角色，会看到所有工作区）。
2. 完整增量必须覆盖所有 `/v1` 子路由（workspace、thread、document、OpenAI 兼容、embed 等）。旧的实例级 key 在多用户模式下只保留管理员语义；未覆盖全部路由之前，不得声称 Web/CLI 一致。
3. MVP 其余缺口以"扩展上游"的方式补齐：
   - 索引任务持久化、失败重试、替换语义；
   - 删除一致性策略（向量、向量缓存、已存引用）；
   - 原文保留 + 鉴权预览/下载 + 页码定位；
   - MCP 每用户凭证注入 + 调用审计 + 写操作确认；
   - 工作区可选模型白名单。
4. devbox 切换到 Node 24（上游 `.nvmrc` 为 `v24.22.2`，`docker/Dockerfile` 使用 `node_24.x`）。

## 翻转条件

- 专属 VM 可扩到 10–12 GB 以上，且接受 EE 许可（或接受用逐用户邮箱 ACL 代替部门）→ Onyx 更优。
- 需要文档级多对多共享（一份文档对多个部门可见且不重复嵌入），或 MCP 每用户 OAuth 成为硬需求 → 重新评估 LibreChat。
- 上游合入用户级 API key（#6661）→ 改为 rebase 到上游实现。

## 证据来源与局限

- 取证方式：派发 18 个子代理，0 失败（3 个候选取证、6 个分视角对抗核查、1 个完整性审查、8 个补证）。派发授权来自用户在会话中开启的 Ultracode 多代理编排。
- 全部为静态代码阅读，未构建、未运行；资源判断中，AnythingLLM 与 Onyx 引用官方声明，LibreChat 为估算。
- 完整性审查提出 10 个决策相关问题，补证了前 8 个。未补证的 2 个是：Onyx 用户文件路径的重试行为，以及三候选统一口径的运行冒烟。它们不改变结论，因为 Onyx 已被许可与资源约束排除；所选底座的运行验证由实施计划首个单元完成。
- 上游 issue/PR 状态查询于 2026-11-27。
