---
title: 索引错误分类（瞬时 vs 永久）— 交付报告
role: reliability（codex-ckb-reliability）
worktree: /Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-reliability
branch: codex/ckb-reliability
baseline_sha: 63b1f80
implementation_commit: 839697752e7bb15a3367c32aa9817902ff1a3d14（codex/ckb-reliability，未 push）
canonical_task_id: R2-index-error-classification（HANDOFF.md v2，取代 v1 的"正式任务 R1"；与 R1-workspace-lookup-transient-error 是两件不同的事，见下方消歧）
status: 已实现并验证，已提交到本地分支，未 push
---

# 消歧（承接 HANDOFF.md v2 的编号裁定）

本报告对应 HANDOFF.md v2 第 2 节的**任务 R2**（原 v1 的"正式任务 R1：索引错误分类"，v2 重新编号避免与用户当轮直接指派、已被 integrate 验收为 canonical **R1** 的"工作区查找瞬时错误"混淆）。两者报告分开存放：

- R1-workspace-lookup-transient-error → `docs/handoffs/R1-reliability-workspace-lookup-transient-error.md`（已交付，integrate 已验收"不要求返工"）。
- R2-index-error-classification → 本文件。

两项修复在同一次提交（`8396977`）里，因为落地时发现它们都只改 `DocumentIndexWorker/index.js` 里不重叠的区域，拆开提交需要在同一批未提交改动上做 hunk 级拆分，收益小于风险，故按 integrate 在 v2 里"提交当前工作区"的要求合并为一次提交，commit message 里逐条分段说明。

---

## 1. 问题与现状（HANDOFF 给出，已核实属实）

索引 worker 此前只有一个粗粒度布尔值 `retryable`：`models/documents.js` 的 `embedDocument` 和 `models/documentIndexJob.js` 的 `markAttemptFailed` 都是手写 `true`/`false`，没有错误类型。嵌入服务返回的 **401/400/404 这类配置错误**会被当成瞬时错误重试，白白消耗 `maxAttempts`（embed/replace 默认 3）和约 30 秒退避才最终失败；`failed` 状态也无法说明"确属永久失败"还是"重试耗尽"。

## 2. 根因排查中发现的一个额外 bug（超出"现状描述"，实测验证）

`utils/EmbeddingEngines/genericOpenAi/index.js` 原本已经在尝试提取 HTTP 状态码：

```js
e.type = e?.response?.data?.error?.code || e?.response?.status || "failed_to_embed";
```

这是 **openai SDK v3（axios 内核）的错误形状**。项目实际安装的是 `openai@4.95.1`（`package.json` 确认），v4 SDK 内部不再用 axios，异常对象上**没有** `.response`，状态码直接在 `.status`，解析后的错误体在 `.error`。也就是说这一行**从来没有正确工作过**——`e.response` 恒为 `undefined`，`e.type` 恒落到兜底值 `"failed_to_embed"`，真实状态码从一开始就没被正确提取，不是"提取到了但后来被丢弃"。

**验证方式（不是猜测）**：写了一个独立的最小复现脚本，起一个本地 HTTP 服务器按 mock-llm `/__faults` 的真实响应体形状（`{error:{message, type}}`）返回 401/404/429/500，用真实安装的 `openai@4.95.1` 发起请求并打印异常对象的全部自有属性。结果：

| 注入状态码 | `constructor.name` | `e.status` | `e.error.type`/`.code` | `e.response` |
|---|---|---|---|---|
| 401 | `AuthenticationError` | `401` | `server_error` | `undefined` |
| 404（带 `code:"model_not_found"`） | `NotFoundError` | `404` | `code: "model_not_found"` | `undefined` |
| 429 | `RateLimitError` | `429` | `server_error` | `undefined` |
| 500 | `InternalServerError` | `500` | `server_error` | `undefined` |
| 连接失败 | `APIConnectionError` | `undefined` | — | `undefined` |

脚本已清理（临时目录，不入库），表格数据来自实际运行输出，可按需重新生成。

修复：`e.type` 改用 `e?.error?.code || e?.status || "failed_to_embed"`（`message` 的取值逻辑保持原有效果不变，因为 `e.response.*` 恒为 undefined 时它本来就是空操作），并把 `status` 显式挂到最终抛出的 `Error` 上（之前是 `new Error(...)` 新建对象，只留了 `message`，其余属性全部丢失）。

## 3. 设计：`ErrorKind` 分类

新文件 `utils/DocumentIndexWorker/errorClassification.js`：

```
missing_source          永久 — 源文件缺失/不可读（已有行为，现在补上标签）
embedder_config         永久 — 嵌入服务 4xx（除 429）
embedder_rate_limited   瞬时 — 429
embedder_server_error   瞬时 — 5xx
network                 瞬时 — 无 HTTP 状态码（连接失败、DNS、超时）
timeout                 瞬时 — 单次尝试硬超时（AttemptTimeoutError）
unknown                 瞬时 — 其余未分类异常（含瞬时 DB 错误），保持原有保守默认
```

`classifyEmbedderError({status})`：`status` 是数字且 `===429` → `embedder_rate_limited`；`>=500` → `embedder_server_error`；`>=400`（含 403/422 等未被 HANDOFF 字面列出的 4xx）→ `embedder_config`；其余（包括非数字、`undefined`）→ `network`。4xx 里只把 429 排除在"永久"之外，不是只特判 400/401/404 三个值——同一个 HTTP 语义规则覆盖全部 4xx，更不容易遗漏边界值（403/422 等）。

## 4. 改动清单与数据流

```
genericOpenAiEmbedder.embedChunks()          抛出的 Error 带 .status
  → lance/index.js addDocumentToNamespace() 的 catch
      返回 {vectorized:false, error, errorStatus: e.status}   ← 新增字段
  → documents.js embedDocument()
      classifyEmbedderError({status: errorStatus}) → {kind, retryable}
      返回 {document:null, error, retryable, errorKind: kind}
  → DocumentIndexWorker#execute/#settle
      markAttemptFailed(job, error, {retryable, errorKind})
  → documentIndexJob.js markAttemptFailed()
      持久化 errorKind 列（queued 与 failed 两种转移都写，markSucceeded 时清空）
```

- `models/documents.js`：`embedDocument` 的"源文件缺失"分支打 `missing_source`；"未能向量化"分支改调用 `classifyEmbedderError`，不再硬编码 `retryable: true`。
- `models/documentIndexJob.js` + `prisma/schema.prisma` + 迁移 `20261129190000_document_index_jobs_error_classification`（HANDOFF v1/v2 均预留此时间戳给 R2，内容为 `ALTER TABLE "document_index_jobs" ADD COLUMN "errorKind" TEXT;`，只新增可空列，不改已有数据/字段）：`markAttemptFailed` 新增 `errorKind` 选项并持久化；`markSucceeded` 同步清空，避免重试后成功的任务还留着上一次失败的分类。
- `utils/DocumentIndexWorker/index.js`：`#attempt` 的超时/意外异常 catch 打 `timeout`/`unknown`；`#loop()` 里"绝不让单个任务停止循环"的兜底 catch（处理 `#loadWorkspace` 等跳出 `#attempt` 之外的异常）同样打 `unknown`；`#settle` 把 `outcome.errorKind` 透传给 `markAttemptFailed`。

### 4.1 `lance/index.js` 改动对其他调用方的影响（逐一核实，不是假设）

`addDocumentToNamespace` 的 catch 分支新增 `errorStatus` 字段是本次唯一一处**不在 HANDOFF 原始允许文件清单内**的改动——不加这一行，`documents.js` 永远拿不到状态码（会在这一层被 `error: e.message` 拍扁成纯文本，分类函数无信号可用）。为确认这是安全的纯增量改动，`grep` 了全仓库对 `.addDocumentToNamespace(` 的全部调用点：

| 调用方 | 取值方式 | 受影响？ |
|---|---|---|
| `models/documents.js:156`（本次改动的使用方） | 解构 `{vectorized, error, cancelled, errorStatus}` | 按预期使用新字段 |
| `utils/agents/aibitat/plugins/memory.js:133` | 只解构 `const { error } = await ...` | 否，忽略其余字段 |
| `jobs/embedding-worker.js:109` | 只解构 `const { vectorized, error } = await ...` | 否；且此文件本身已确认是死代码（`EmbeddingWorkerManager.embedFiles` 全仓库零调用方，见 R1 报告与本报告附注） |
| `jobs/sync-watched-documents.js:110` | 直接 `return` 整个结果对象，调用方 `syncQueue` 只读 `embedResult.vectorized`/`embedResult.error` | 否，没有做穷尽性的 key 比对 |

四个真实调用点全部核实完毕，没有一个会因为结果对象多出一个字段而改变行为。

## 5. 测试

### 5.1 新增/修改

- **新建** `__tests__/utils/DocumentIndexWorker/errorClassification.test.js`：400/401/403/404/422 → `embedder_config`；429 → `embedder_rate_limited`；500/502/503/504 → `embedder_server_error`；无 status / 非数字 status → `network`；`PERMANENT_KINDS` 与函数行为一致性校验。
- **扩展** `__tests__/models/documents.lifecycle.test.js`（新增 `describe("error classification (R1)")`，用真实 `Document.embedDocument` + mock 过的 `VectorDb.addDocumentToNamespace`，不是把 `embedDocument` 本身 mock 掉）：源文件缺失 → `missing_source`；401/400/404 → `embedder_config` 且 `retryable:false`；429/500/503 → 对应瞬时分类且 `retryable:true`；无 status → `network`；`addDocumentToNamespace` 直接抛出（而非返回 `{vectorized:false}`）时同样按 `.status` 分类。
- **扩展** `__tests__/models/documentIndexJob.test.js`（新增 `describe("error classification persistence (R1)")`）：`markAttemptFailed` 在 `queued` 和 `failed` 两种转移上都持久化 `errorKind`；永久错误首次失败（`attempts===1`）与瞬时错误耗尽重试（`attempts===maxAttempts`）都是 `status:"failed"`，但 `errorKind` 能区分两者；手动 `retry()` 归零 `attempts` 后，同样的永久错误立即再次永久失败（不循环）；`markSucceeded` 清空 `errorKind`。
- **扩展** `__tests__/utils/DocumentIndexWorker/index.test.js`：`#settle` 正确透传 `Document.embedDocument` 返回的 `errorKind`（新增用例，模拟 401 配置错误，断言 `attempts===1` 且不再重试）；超时路径的既有用例补充断言 `errorKind: ErrorKind.timeout`；`#loop` 兜底捕获的既有用例（R1 报告里那条"keeps processing the queue when a job throws unexpectedly"）补充断言 `errorKind: ErrorKind.unknown`。
- **扩展** `tests/e2e/30-indexing.test.mjs`：新增"索引错误分类（R1）：嵌入服务返回配置类错误（401）时首次失败即永久失败，不消耗重试预算"（用 `/__faults` 的 `status:401` 注入，mock-llm 已原生支持按状态码注入，未改动 mock-llm 本身，`docs/testing.md` 无需同步）；既有的"源文件缺失不重试"用例补充 `errorKind === "missing_source"` 断言。

### 5.2 RED → GREEN（三个集成点逐一验证，不是只跑一次全绿就收尾）

用 `edit` 工具直接在三个关键集成点做"改回硬编码 → 跑对应新测试 → 确认按预期失败 → 改回分类逻辑 → 确认恢复通过"，不依赖 git patch（两轮会话的改动叠在同一批未提交文件里，git 层面的 hunk 分离在尝试后证明不可靠，反向打补丁会牵连到更早的 R1 修复，已改用这种更精确的方式）：

- **Layer A**（`documents.js` 的 `classifyEmbedderError` 调用）：改回 `retryable: true` 硬编码 → `documents.lifecycle.test.js` 的 8 条新用例全部按预期失败（401/400/404 不再标永久、429/5xx 丢失具体分类、network/抛出路径丢失 `errorKind`）→ 改回后 21/21 通过。
- **Layer B**（`documentIndexJob.js` 的 `errorKind` 持久化）：去掉 `data` 里的 `errorKind` 字段（含 `markSucceeded` 的清空）→ 4 条新用例全部按预期失败（`errorKind` 始终是 `undefined`）→ 改回后 33/33 通过。
- **Layer C**（`DocumentIndexWorker#settle` 的透传）：去掉 `errorKind: outcome?.errorKind ?? null` → 新增的"fails immediately on a permanent embedder error"用例按预期失败（`errorKind` 变成 `null`）→ 改回后恢复通过。

每次"改回"之后都用 `diff` 核对生产代码与预期修复逐字节一致，确认回滚动作本身没有引入新差异。

### 5.3 实际命令与退出码（隔离环境 profile `ckb-reliability`）

```
env/bin/dx sh -c 'cd upstream/anything-llm && npx jest \
  server/__tests__/utils/DocumentIndexWorker/errorClassification.test.js \
  server/__tests__/models/documentIndexJob.test.js \
  server/__tests__/models/documents.lifecycle.test.js \
  server/__tests__/utils/DocumentIndexWorker/index.test.js --runInBand'
```
退出码 `0`，`Tests: 97 passed, 97 total`（4 个套件）。

```
env/bin/dx sh -c 'cd upstream/anything-llm && npx jest \
  server/__tests__/utils/DocumentIndexWorker/ \
  server/__tests__/models/documentIndexJob.test.js \
  server/__tests__/models/documents.lifecycle.test.js --runInBand'
```
退出码 `0`，`Tests: 114 passed, 114 total`（6 个套件，含 `namespaceLock.test.js`、`replacementUploadCleanup.test.js` 的无回归确认）。

```
env/bin/dx sh -c 'cd upstream/anything-llm/server && npx eslint \
  utils/DocumentIndexWorker/index.js utils/DocumentIndexWorker/errorClassification.js \
  models/documents.js models/documentIndexJob.js \
  utils/EmbeddingEngines/genericOpenAi/index.js utils/vectorDbProviders/lance/index.js'
```
首次退出码 `1`（5 处 prettier 格式问题，非逻辑错误），`--fix` 后退出码 `0`；`--fix` 之后重跑上面两条 jest 命令确认仍然全绿（格式化没有改变行为）。

```
env/bin/dx sh -c 'cd upstream/anything-llm/server && npx jest --maxWorkers=2'
```
退出码 `1`，`Tests: 2820 passed, 6 failed, 2826 total`（147 个套件，4 个失败：`mcpServers.test.js`、`instanceLease.test.js`、`effectiveModel.test.js`、`AiProviders/reasoningEffort/requestBody.test.js`）。逐一 `grep` 确认这 4 个文件**零处**引用 `DocumentIndexWorker`/`documentIndexJob`/`models/documents`/`errorClassification`/`genericOpenAi`/`vectorDbProviders/lance`；失败原因分别是：真实 SQLite 并发测试在 2 核 VM 上超时、jest worker 被 SIGKILL（3 GiB VM 跑全量测试时的 OOM）、缺 `STORAGE_DIR`/未跑数据库迁移导致 `workspace_documents` 表不存在、MCP 服务器删除逻辑的既有问题——与本次改动无因果关系，是本次为隔离验证专门起的最小化环境（只装 server 依赖、未跑 `yarn setup:envs`、2 核/3 GiB）造成的环境缺口，不是回归。

```
env/bin/e2e --no-reset tests/e2e/30-indexing.test.mjs
```
运行两次，退出码均为 `1`，均为 `tests 10 / pass 9 / fail 1`。**本次新增的 401 用例两次都通过**；既有的 AE6（瞬时错误第 3 次成功 / 耗尽重试后手动重试成功）、源文件缺失不重试、`/v1` 重试、删除期间取消等用例两次都通过。唯一失败的用例两次都是同一条——"U4：两个请求并发加入同一路径，只产生一个活动任务（真实 SQLite 上的部分唯一索引兜底）"，应用日志显示 `PrismaClientKnownRequestError...Raw query failed. Code: 5. Message: database is locked`，栈顶在 `DocumentIndexJob.enqueue` → `writeTransaction`，是三个并发请求下 SQLite 真实写锁竞争超时，不涉及本次任何改动的代码路径；在资源受限的验证 VM（2 核/3 GiB）上对并发敏感的测试更容易触发这类瞬时锁等待，判断为环境资源约束导致的已知脆弱点，不是回归（两次运行失败的是同一条，不是随机哪条失败，排除了"改动导致新的不稳定"的可能）。

### 5.4 真实应用栈的环境问题与规避（供 integrate/platform 参考）

本次为了跑通 `tests/e2e/30-indexing.test.mjs`，按之前 R1 报告的方式新建了独立 Colima profile `ckb-reliability` 并起了完整应用栈（`env/bin/app-up`）。**发现一个会影响任何角色独立验证完整应用栈的环境问题**：`env/compose.app.yml` 把 AnythingLLM 的宿主机端口硬编码为 `127.0.0.1:13001`，不随 Colima profile 变化。共享的默认 profile `ckb` 已经用这个端口跑了一个长期实例（挂载的是 `company_know_base`），我自己 profile 里全新构建的容器尝试绑定同一个宿主机端口时，`env/bin/app-up` 的就绪检查（`curl http://127.0.0.1:13001/api/ping`）实际上一直在探测**另一个 profile 的、早已就绪的实例**，而不是我自己刚构建的容器——导致就绪检查"秒过"，但紧接着 `seed`/e2e 在 devbox 内通过内部网络名 `anythingllm:3001` 访问的其实是我自己 profile 里那个还没真正准备好的容器，表现为 `getaddrinfo ENOTFOUND anythingllm` 与"播种失败：fetch failed"。

**没有修改任何共享文件来解决这个问题**：本地写了一个不入库的 Docker Compose override 文件（`-f env/compose.yml -f env/compose.app.yml -f <临时override>`），只把 AnythingLLM 的宿主机端口临时改绑到 `13011`，手动走一遍 `app-up` 内部等价的步骤（`compose up -d` → 等 `/api/ping`(13011) → `env/bin/seed` → `env/bin/e2e --no-reset`）。`env/bin/seed`、`env/bin/e2e`、`tests/e2e/` 全部通过 devbox 内部的服务名访问 AnythingLLM，不涉及宿主机端口，因此不受这个 override 影响，行为与直接用 `env/bin/app-up` 完全一致。

这个问题**不是本次改动引入的，也不是 R1/R2 范围内的**，登记在这里供 platform/integrate 参考：HANDOFF.md v2 第 0.3 节已经在讨论"跨角色 compose 项目名参数化"这个更大的共享变更并裁定"本轮不做、留作后续"，上面这个宿主机端口硬编码问题是同一类根因的一个具体症状。

## 6. eval / trace / deploy / security 影响

- **eval**：无影响，不触碰检索/嵌入质量相关代码。
- **trace**：无新增追踪点；`recordIndexAttempt` 的 `outcome` 标签（`succeeded`/`retry`/`failed`/`cancelled`）语义不变，`errorKind` 是任务记录上的新字段，不是追踪 span 的属性。
- **deploy**：新增 1 个 schema 迁移（见下），无新依赖、无新环境变量、无 Dockerfile/compose 改动（env/compose.app.yml 的 override 只是本地验证用的临时文件，未入库）。
- **security**：无新增攻击面；`errorKind` 的取值是内部枚举字符串（`embedder_config` 等），不含错误原文，和 `lastError`（仅管理员可见）相比风险更低，本次未对 `errorKind`做额外的可见性收紧，因为它不比现有的 `hasError` 布尔值泄露更多信息。
- **迁移说明**：`20261129190000_document_index_jobs_error_classification`，`ALTER TABLE "document_index_jobs" ADD COLUMN "errorKind" TEXT;`，只新增一个可空列，不改已有字段/数据，向后兼容（旧版本代码读到这张表会忽略这一列；本次代码读到没有这一列的旧库会在 `markAttemptFailed`/`markSucceeded` 的 `updateMany` 里把 `errorKind` 写成多余字段——**该迁移是本次改动的硬依赖，不能跳过**，否则这两处写入会在真实 SQLite 上报 "no such column" 而不是静默忽略）。回滚：`ALTER TABLE "document_index_jobs" DROP COLUMN "errorKind";`（SQLite 3.35+ 原生支持）。
- 与 security 新分配的迁移 `20261129200000_mcp_credential_url_binding`（不同表 `user_mcp_credentials`，不同列 `serverUrlHash`）核对无任何重叠，两个时间戳是 HANDOFF.md v2 第 1 节已经分别裁定好的不冲突号段，已确认各自 worktree 里只有这一个新迁移，无需我方再行仲裁。

## 7. 未验证项

- `tests/e2e/30-indexing.test.mjs` 里唯一失败的并发去重用例未在"更宽松资源"的环境下复核排除，判断为环境资源约束但没有做"换更大规格 VM 重跑确认必然变绿"这个更彻底的排除动作。
- 429/5xx 的 e2e 覆盖沿用既有 AE6 用例（默认故障状态码 500），未新增显式的 429 e2e 用例；单元/集成层面已覆盖 429/500/502/503/504 的分类正确性。
- `genericOpenAi/index.js` 没有独立的单元测试文件（项目里 `__tests__/utils/AiProviders/genericOpenAi/` 测的是同名但不同的聊天 Provider 类，不是本次改的 `EmbeddingEngines/genericOpenAi` 的 `GenericOpenAiEmbedder`，确认过去就没有对应的单测基础设施）；该修复的证据是独立复现脚本的真实 SDK 调用结果（第 2 节表格）+ e2e 401 用例的端到端覆盖，不是 mock 单测，按要求如实标注这个验证层级的差异。
- `lance/index.js` 的 `addDocumentToNamespace` catch 分支本身没有新增隔离单测验证 `errorStatus` 透传（该文件现有测试均未覆盖这条 catch 分支），由 e2e 401 用例端到端覆盖，加上 `documents.lifecycle.test.js` 里对"调用方契约"的显式测试（mock 的 `addDocumentToNamespace` 直接返回/抛出带 `errorStatus`/`.status` 的结果）。

## 8. 后续建议（不等待确认即可执行的部分已经做完）

- `queueReplacement()` 里 `Document.get()` 的同类吞异常问题（见 R1 报告 2.1 节、HANDOFF v2 第 3 节）：维持"独立小任务、不阻塞 R2"的判断，本次未处理。
- `env/compose.app.yml` 宿主机端口硬编码导致多 profile 无法真正并行跑完整应用栈（第 5.4 节）：建议和 HANDOFF v2 第 0.3 节已登记的"跨角色 compose 命名空间参数化"合并成同一项后续工作，不建议我现在顺手改（涉及共享文件，且 platform 已经给出了更完整的参数化方案）。
