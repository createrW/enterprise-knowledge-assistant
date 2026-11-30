---
title: 瞬时 DB 错误被误判为工作区删除导致索引/清理任务被永久取消 — 修复报告
role: reliability（codex-ckb-reliability）
worktree: /Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-reliability
branch: codex/ckb-reliability
baseline_sha: 63b1f80
implementation_commit: 无（未提交；用户未在本轮要求提交）
status: 已实现并验证，未提交、未 push
---

# ⚠️ 编号消歧（请先读，再看正文）

本文件标题沿用用户在本轮对话中对这项工作的称呼 **"R1"**，但它**不是** `.handoff/HANDOFF.md`（integrate 角色于本次会话进行中才发布，`last_updated: 2026-11-29T18:30:00-08:00`）里正式编号的 **任务 R1（索引错误分类）**。两者是完全不同的两件事，只是恰好同名——这正是 `HANDOFF.md` 自己在"编号消歧"一节提醒过的那类情况（它警示的是计划 R 编号与角色任务 R 编号撞车，这里是角色任务 R 编号与用户当轮临时指代之间又撞了一次）：

| | 用户本轮指派并已在本文件报告的工作 | `HANDOFF.md` 任务 R1（索引错误分类） |
|---|---|---|
| 问题 | 工作区存在性检查里的**瞬时数据库错误**被吞成 `null`，和"工作区真的被删除"无法区分，导致索引/清理任务被 `markCancelled` **永久取消**而不是重试 | 嵌入服务返回的 **HTTP 错误码**（401/400/404 vs 429/5xx）目前都被当成同一个布尔 `retryable`，配置类错误会白白重试 2 次才失败 |
| 触碰的函数 | `DocumentIndexWorker#attempt()` 顶部的工作区查找（新增 `#loadWorkspace`） | `#attempt()` 的 `catch` 分支与 `#settle()`、`documents.js#embedDocument`、`documentIndexJob.js#markAttemptFailed`、新文件 `errorClassification.js` |
| 文件重叠 | 仅 `DocumentIndexWorker/index.js`（且是函数内不重叠的区域） | `DocumentIndexWorker/index.js` + `models/documents.js` + `models/documentIndexJob.js` + `EmbeddingEngines/genericOpenAi/index.js`（新建一个文件） |
| 本文件状态 | **已完成、已验证** | **未开始**（本轮未实施） |

我没有在本次改动中触碰 `errorClassification`/`genericOpenAi` 相关任何内容，也没有在 `documentIndexJob.js`/`documents.js` 里新增错误分类字段。两份工作在代码上互不冲突（`#loadWorkspace` 只改了 `#attempt` 最前面"拿工作区"这一步，`catch`/`#settle` 分支原样未动），后续谁来做 `HANDOFF.md` 的正式任务 R1 都不受这次改动影响。

**是否需要我接着做 `HANDOFF.md` 的正式任务 R1（索引错误分类），请用户明确告知**——那是一个新文件 + 4 处改动 + 可能的 schema 迁移 + mock-llm 故障注入扩展的独立工作量，本轮未经用户要求不会展开。为避免覆盖 `HANDOFF.md` 第 2 节给正式任务 R1 预留的文件名 `docs/handoffs/R1-reliability.md`，本报告使用了不同的文件名。

---

## 1. 问题与根因

### 1.1 现象（用户描述，已核实为真实 bug）

`DocumentIndexWorker#attempt()` 在每次尝试开头检查工作区是否存在：

```js
const workspace = await Workspace.get({ id: job.workspaceId });
if (!workspace) {
  await DocumentIndexJob.markCancelled(job.id, "Workspace no longer exists.");
  return "cancelled";
}
```

`models/workspace.js` 的 `Workspace.get()` 把**任何**查询异常都吞成 `null`：

```js
get: async function (clause = {}) {
  try {
    const workspace = await prisma.workspaces.findFirst({ where: clause, include: { documents: true } });
    if (!workspace) return null;
    return { ...workspace, ... };
  } catch (error) {
    console.error(error.message);
    return null;          // <- 瞬时错误（连接中断、SQLITE_BUSY…）与"真的不存在"在这里合并了
  }
},
```

结果：一次瞬时数据库错误（连接抖动、`SQLITE_BUSY` 等）会被 `#attempt` 当成"工作区已被删除"，调用 `markCancelled`——这是一个**终态**，不会重试、不会退避，和其他瞬时错误的处理方式（见类顶部注释"绝不让单个任务停止循环（例如瞬时的数据库错误）"，以及 `#loop()` 里真实存在的兜底 `catch`）完全不一致。受影响的不只是 embed/replace，`purge`（清理）任务走的是同一个 `#attempt()`，所以"索引"和"清理"任务都会被误杀。

### 1.2 根因定位方式

读代码 + 读现有测试，不是猜测：

- `models/workspace.js:391-412`（`Workspace.get`）的 `try/catch` 把异常变成 `null`，调用方因此拿不到"查询失败"和"行不存在"的区别。
- 现有测试 `__tests__/utils/DocumentIndexWorker/index.test.js` 里原本有两条用例用 `jest.mock("models/workspace", ...)` 把整个模型替换掉，再用 `Workspace.get.mockRejectedValueOnce(...)` 模拟"抛错"——但**真实的 `Workspace.get()` 永远不会 reject**，只会 resolve 成 `null`。这两条测试验证的是一个在生产代码里不可能发生的调用形状，给出了虚假的信心，恰好匹配用户要求的"明确真实存储验证与依赖桩验证的区别"。

## 2. 修复方案

**没有改 `models/workspace.js`。** 该文件被 `HANDOFF.md` 第 1 节列为"若与其他任务重叠需 lead 仲裁"的敏感文件，调用方遍布全仓库（鉴权、路由、Agent 等多处都依赖它现有的"失败就返回 null"语义，这是`HANDOFF.md`/计划里已经记录、刻意搁置到后续的已知行为，见附录 A 的 `models-12`）。改 `Workspace.get()` 本身影响面太大，不是"最小修复"。

改为在 `DocumentIndexWorker` 内部**绕开** `Workspace.get()`，直接查 Prisma（不吞异常），完全类似本文件里已有的 `#findRecorded()` 写法：

```js
// #attempt() 顶部
const workspace = await this.#loadWorkspace(job.workspaceId);
if (!workspace) {
  await DocumentIndexJob.markCancelled(job.id, "Workspace no longer exists.");
  return "cancelled";
}
```

```js
#loadWorkspace(workspaceId) {
  const prisma = require("../prisma");
  return prisma.workspaces.findUnique({ where: { id: workspaceId } });
}
```

效果：
- **真的不存在**（`findUnique` 正常 resolve 为 `null`，没有异常）：行为与之前完全一致，仍然 `markCancelled`。
- **查询本身失败**（`findUnique` reject）：异常不再被吞掉，原样向上抛出，经 `#attempt`（此处不在 try/catch 内）→ `runJob`（只有 `finally`，不吞）→ `#loop()` 的兜底 `catch`（本来就存在，专门写着"绝不让单个任务停止循环（例如瞬时的数据库错误）"）→ `markAttemptFailed(job, ..., {retryable: true})`，按现有退避策略重试，`maxAttempts` 耗尽才真正失败，而不是第一次查询失败就被永久取消。

副作用：顺带去掉了 `Workspace.get()` 为 API 响应准备的 `include: { documents: true }` 预加载（worker 这里只用得到 `id`/`slug`），对这个高频轮询路径是一个小的性能改善，不是本次修复的目的但也不是坏事。

### 2.1 发现但未处理的同类问题（供排期参考）

同一个文件里 `queueReplacement()` 调用 `Document.get({...})` 查"被替换的旧文档是否存在"：

```js
const previous = replaces ? await Document.get({ workspaceId: workspace.id, docpath: String(replaces) }) : null;
if (!previous) return { status: 404, error: "Document to replace was not found in this workspace." };
```

`models/documents.js` 的 `Document.get()` 是**同一种写法**（`try/catch` 把异常吞成 `null`）。现有测试 `replacementUploadCleanup.test.js` 第 93-100 行也有一条 `Document.get.mockRejectedValue(...)` 用例，断言 `enqueueReplacement(...)` 应该 reject——这条断言同样建立在"真实 `Document.get()` 会 reject"这个不成立的前提上。

**影响比工作区那个轻**：这里还没有任何任务被创建，瞬时错误的后果是用户收到一个错误的 404（"文档不存在"）而不是 500，不会导致任务被永久取消或数据被污染，是一次性的请求级问题而不是任务状态机问题。按"修复最小化、不顺手扩大范围"的要求，本轮**没有修**，记录在这里供后续开一个独立小任务（类似用户提到的 R2/R3 模式）处理，连带修一下那条用错误前提断言的测试。

## 3. 改动文件

- `upstream/anything-llm/server/utils/DocumentIndexWorker/index.js`：新增私有方法 `#loadWorkspace`，`#attempt()` 改用它（+17/-2 行）。
- `upstream/anything-llm/server/__tests__/utils/DocumentIndexWorker/index.test.js`：
  - 移除整体 mock 掉 `models/workspace` 的写法，改为给内存版 Prisma 客户端新增 `workspaces` 表（`findUnique`），默认种子 `{ id: 7, slug: "rd" }`，与文件里其余硬编码的工作区形状一致。
  - 两条原本 `Workspace.get.mockRejectedValueOnce(...)` 的既有用例，改为在 `prisma.workspaces.findUnique` 这个真实调用点注入（断言不变）。
  - 新增两条用例：
    - "does not cancel the job when the workspace lookup itself fails transiently (R1)"：直接断言 `worker.runJob()` 在查询失败时**原样抛出**、任务停在 `processing`（不会被静默转成 `cancelled`）。
    - "cancels the job once the workspace genuinely no longer exists"：补上一条此前完全没有用真实代码路径验证过的用例——工作区行真的不存在时仍然正确 `cancelled`。

未改动 `models/workspace.js`、`models/documents.js`、`models/documentIndexJob.js`、`patches/`、`package.json`、`CHANGELOG.md`、`.gitignore`、MCP、frontend、任何部署相关文件。

## 4. 验证

### 4.1 环境

`HANDOFF.md`（本次会话中途发布）事后确认我自行搭建的隔离环境做法与其规定完全一致：独立的 Colima profile `ckb-reliability`（未使用共享的默认 profile `ckb`——那个 VM 的 `/workspace` 挂载的是主干 worktree `company_know_base`，不是本 worktree，已验证过并避开）。

- `CKB_COLIMA_PROFILE=ckb-reliability CKB_VM_CPUS=2 CKB_VM_MEMORY=3 CKB_VM_DISK=20 env/bin/vm-up`
- `env/bin/dx sh -c "cd upstream/anything-llm && yarn install"`（root，6s）
- `env/bin/dx sh -c "cd upstream/anything-llm/server && yarn install"`（server 全部 88+18 个依赖）
- 验证结束后 `env/bin/vm-down --delete` 完全清理，`colima list` 确认 `ckb`、`qiyegd` 两个既有 profile 未受任何影响。
- 与 `HANDOFF.md` 建议（`vm-down` 不加 `--delete`，保留镜像与 `node_modules` 卷）的差异：我用了 `--delete` 彻底删除，下次需要在此 worktree 验证时要重新拉镜像、重新装依赖（慢一些）。当时 `HANDOFF.md` 还不存在，是我自己选的更保守的清理方式，如实记录。

### 4.2 真实存储验证与依赖桩验证的区别（按要求明确说明）

本次新增/修改的测试属于**"真实 model/worker 代码路径 + Prisma 方法级别注入的内存 double"**这一档——和这个文件里原本所有其他用例使用的手法完全一致（文件头部注释原话："DocumentIndexWorker 使用真实的任务 model（内存 prisma）和桩化的嵌入步骤"），不是本次新引入的降档。具体：

- **真实**：`DocumentIndexWorker` 类的全部方法（`#attempt`、`#loadWorkspace`、`#loop`、`runJob`）、`DocumentIndexJob` 模型的全部方法都是真实代码，未被 mock。
- **注入点在 Prisma 方法这一层**：只有 `require("../prisma")` 返回的对象是手写的内存实现（`jest.fn()` 包装的 `findUnique`/`updateMany`/… ），可以用 `.mockRejectedValueOnce(...)` 在**真实调用点**模拟数据库异常，而不是像修复前那样 mock 掉 `Workspace` 这个模型本身。
- **不是**：真实 SQLite 文件、真实 LanceDB、真实 HTTP。这一层的"真实存储"验证属于 `tests/e2e/`（例如 `workspace-delete-during-indexing.sh`、`30-indexing.test.mjs`），本轮**没有运行**——那套用例验证的是"工作区真的被删除"这条已有分支（我的改动没有改变这条分支的行为，RED/GREEN 都确认了这一点），和本次修的"查询瞬时失败"是不同的分支，不在本次改动的因果链上，因此判断为非必需；如果需要我可以另外跑一遍，但会涉及起完整应用栈（anythingllm + mock-llm + mock-mcp），没有在本轮做。

### 4.3 RED → GREEN（证明新测试真的在验证这个 bug，不是摆设）

1. 生产代码临时回退到修复前状态（`git diff` 另存为补丁后 `git checkout --`），只保留测试改动，跑新增/修改的 4 条用例：

   ```
   env/bin/dx sh -c 'cd upstream/anything-llm && npx jest server/__tests__/utils/DocumentIndexWorker/index.test.js -t "R1|throws unexpectedly|fallback requeue fails|genuinely no longer exists" --runInBand'
   ```

   因为旧版 `#attempt()` 依赖真实 `Workspace.get()`，而它又会拉入 `WorkspaceParsedFiles`/`User`/`helpers` 等一堆这份单测完全没 mock 的依赖，直接跑全文件会因为无关的加载链报错（25/29 失败，和本 bug 无关）。改为在**同一个调用点**（`prisma.workspaces.findUnique`）临时重新接上"吞异常"逻辑（precisely 复刻旧 bug，不引入新依赖），只跑这 4 条：

   ```
   FAIL: keeps processing the queue when a job throws unexpectedly
     期望 {status:"queued", lastError:"SQLITE_BUSY"}，实际 {status:"cancelled", lastError:"Workspace no longer exists."}
   FAIL: recovers a job stuck in processing when even the fallback requeue fails
     期望最终 "succeeded"，实际 "cancelled"
   FAIL: does not cancel the job when the workspace lookup itself fails transiently (R1)
     期望 runJob() reject，实际 resolve 成 "cancelled"
   PASS: cancels the job once the workspace genuinely no longer exists （不依赖吞异常路径，按预期通过，证明测试隔离精确）
   ```

   3 条按预期失败、失败原因逐字匹配诊断，1 条按预期通过——精确复现 bug，没有误伤。

2. 撤销临时的"重新吞异常"脚手架，恢复正式修复（用保存的 diff 核对逐字节一致），重新跑：

   ```
   env/bin/dx sh -c 'cd upstream/anything-llm && npx jest server/__tests__/utils/DocumentIndexWorker/index.test.js --runInBand'
   ```
   `Test Suites: 1 passed, 1 total / Tests: 29 passed, 29 total` 退出码 0。

### 4.4 回归范围

```
env/bin/dx sh -c 'cd upstream/anything-llm && npx jest server/__tests__/utils/DocumentIndexWorker/ server/__tests__/models/documentIndexJob.test.js --runInBand'
```
`Test Suites: 4 passed, 4 total / Tests: 75 passed, 75 total` 退出码 0（覆盖本模块全部三个测试文件 + `documentIndexJob` 模型测试）。

```
env/bin/dx sh -c 'cd upstream/anything-llm && npx jest server/__tests__/endpoints/api/workspaceRetryAndModels.test.js server/__tests__/utils/observability/readiness.test.js server/__tests__/models/documents.lifecycle.test.js --runInBand'
```
（这三个文件是额外找出来的、会引用 `DocumentIndexWorker`/`enqueueEmbeds`/`enqueueReplacement` 的间接相关测试）`Test Suites: 3 passed, 3 total / Tests: 23 passed, 23 total` 退出码 0。

```
env/bin/dx sh -c 'cd upstream/anything-llm/server && npx eslint utils/DocumentIndexWorker/index.js __tests__/utils/DocumentIndexWorker/index.test.js'
```
退出码 0，0 errors（测试文件命中项目既有的 ignore 规则，只有一条 warning，和本次改动无关）。

额外跑了一次**全量** `npx jest --maxWorkers=2`（超出本次要求，出于谨慎）：`20 个 suite 失败 / 144 通过，10 个用例失败 / 2834 通过`。逐一核查后，**全部与本次改动无关**：
- 16 个失败在 `collector/` 下（Git 仓库加载器、puppeteer、HTML 转 Markdown 等）：根因是本次为隔离验证专门起的 `ckb-reliability` 环境**没有装 collector 的依赖/没有生成 `collector/.env`**（我只按本次改动范围装了 root 和 `server` 的依赖）——与 `DocumentIndexWorker`/`Workspace`/`documentIndexJob` 零主题重叠，逐个确认过失败原因（网络依赖、缺 puppeteer 浏览器二进制、缺配置），不是我引入的回归。
- 4 个失败在 `server/` 下（`mcpServers.test.js`、`instanceLease.test.js`、`openaiReasoningStream.test.js`、`effectiveModel.test.js`）：逐一读了失败原因——`instanceLease` 是真实 SQLite 并发测试在 2 核 VM 上超时、`openaiReasoningStream` 是 jest worker 被 SIGKILL（3GB 内存的 VM 跑全量测试时的 OOM symptom）、`effectiveModel` 是缺 `STORAGE_DIR` 环境变量（本次没跑 `yarn setup:envs`）、`mcpServers` 的失败内容是 MCP 服务器删除逻辑，与本次改动无关。四者都不 `require` 本次改动的任何文件（逐一 grep 确认）。
- 结论：这些都是我为了快速、不干扰共享环境而特意搭建的**最小化验证环境**（只装 server 依赖、2 核/3GB、没跑 `setup:envs`）造成的环境缺口，不是代码回归。如果需要在完整环境里把这 20 个重新验证一遍排除疑虑，需要额外装 collector/frontend 依赖、跑 `yarn setup:envs`、给更大的 VM 规格，本轮未做。

## 5. eval / trace / deploy / security 影响

- **eval**：无影响，未触碰检索、嵌入质量或评测相关代码。
- **trace**：无影响，`withSpan`/`recordIndexAttempt` 的调用点和返回的结果标签（`cancelled`/`retry`/`failed`/`succeeded`）语义不变，只是"真的不存在"与"查询失败"两种输入不再被错误地折叠成同一个结果。
- **deploy**：无影响，没有新依赖、没有新环境变量、没有数据库迁移、没有改 Dockerfile/compose/入口脚本。
- **security**：无新增攻击面。方向上是一次可靠性修复：之前"一次数据库抖动就永久丢弃一个索引/清理任务"本身是一个可用性/数据一致性问题（任务被标为终态 `cancelled` 后不会再被任何定时清理或人工重试流程捡回来），修复后这类任务会按现有退避重试，直至真正耗尽 `maxAttempts`。
- **迁移/回滚影响**：无 schema 迁移，无需回滚计划；改动可以单独 revert（只涉及 2 个文件），不影响其他任何功能。

## 6. 未验证项

- 真实 SQLite + 真实 LanceDB 的端到端验证（`tests/e2e/`）未运行，原因见 4.2；判断为非必需，因为本次改动不影响"工作区真的被删除"那条既有分支的行为（已有 RED/GREEN 证据支持这个判断，而不是假设）。
- 全量 `env/bin/e2e`（应用栈级别）未运行——`HANDOFF.md` 明确说明这类集成验证由 integrate 角色统一串行执行，角色自己不需要跑。
- 全量 jest 中发现的 20 个失败（见 4.4）未在"完整配齐环境"下复核排除——判断为与本次改动无关的环境缺口，但没有做"完整装好 collector/frontend 依赖再跑一次全量"这个更彻底的排除动作。

## 7. 后续建议（不等待确认即可执行的部分已经做完；以下需要用户/集成负责人决定）

1. **是否需要我接着实施 `HANDOFF.md` 的正式任务 R1（索引错误分类）**——独立的新工作量，见本文件开头的消歧表格。
2. `Document.get()` 在 `queueReplacement()` 里的同类吞异常问题（第 2.1 节）建议开一个独立小任务处理，顺带修一下 `replacementUploadCleanup.test.js` 里那条建立在错误前提上的测试。
3. 本次用的 `ckb-reliability` Colima profile 已经 `--delete` 彻底清理；如果接下来还要在本 worktree 继续工作，下次 `vm-up` 会比 `HANDOFF.md` 预期的"保留镜像/依赖卷、很快"要慢一些（需要重新拉镜像、重新 `yarn install`）。
