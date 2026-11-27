# 文档更新与删除的一致性策略

本文说明文档加入、替换（更新）、从部门移除、从文档库删除之后，检索、模型上下文、引用和缓存分别如何变化，以及每一步由谁负责。对应计划中的 KTD6、KTD7，实现见 U7、U8。

## 一句话结论

- **哪些文档"活着"只看 SQLite**：某个工作区的活动文档，就是它在 `workspace_documents` 中现存的记录。
- **删除和替换先改记录、后清向量**：读取侧一律按活动文档过滤，所以记录一变，检索、上下文回填和引用立即反映新状态（read-your-delete）。向量、旧引用正文和缓存的物理清理由后台任务完成，失败会按退避重试，最终一致。
- **已生成的回答正文属于会话记录，不做改写**。

## 参与者

| 组件 | 职责 |
|---|---|
| `document_index_jobs` 表 | 持久化的任务队列，操作分 `embed`、`replace`、`purge` 三种。`targetDocId` 在入队时就固定 |
| `DocumentIndexWorker` | 进程内单线程 worker，一次执行一个任务。负责全部嵌入、替换与清理；每次尝试有硬超时；启动时恢复被中断的任务 |
| 命名空间写锁 `withNamespaceLock` | LanceDB 的一切写入（追加、删除、补列、删表）按命名空间串行，无论调用方是谁 |
| LanceDB chunk 的 `docId` 列 | 每个 chunk 记录所属文档，用于按文档精确清理和检索预过滤。旧表在第一次写入时自动补列 |
| `utils/helpers/chat/sources.js` | 计算活动文档集合；把非活动文档的引用转成墓碑；在清理时永久改写已存引用 |
| `WorkspaceChats` 的读取方法 | 所有聊天记录读取（Web 历史、thread、`/v1`、导出、构造 prompt）都经过这里，非活动文档的引用一律以墓碑形式返回 |

## 各操作的时序

### 加入文档（嵌入）

1. 接口入队 `embed` 任务，立即返回任务 id。同一工作区的同一文档同时只有一个活动的 embed/replace 任务，重复入队会返回已有任务。
2. worker 领取任务后，先按 `targetDocId` 删除上一次尝试可能写入的 chunk 和 `document_vectors`，再重新嵌入。重试和重启都不会留下重复或孤儿 chunk。
3. 嵌入成功后，在**一个事务**里检查任务没有被取消，再写入 `workspace_documents`。文档从这一刻起可被检索。
4. 嵌入失败时：
   - 可重试的失败（嵌入服务报错、网络错误、单次尝试超时）退避 10s、20s、40s 后重试，最多 3 次；
   - 源文件缺失立即失败，不重试；
   - 任务最终失败后，worker 再按 `targetDocId` 尽力清理一次该任务可能已写入的 chunk。这些 chunk 不属于活动文档，检索本来就不会命中，清理只是回收存储；
   - 管理员可以手动重试失败的任务。

### 替换（上传新版本）

1. 接口解析新文件，入队 `replace` 任务（新的 `targetDocId`，`replacesDocId` 指向旧版本），立即返回。
2. worker 嵌入新版本。此时新 chunk 已在 LanceDB 中，但新版本还不是活动文档，检索时会被过滤掉，**旧版本继续对外服务**。
3. 嵌入成功后，在**一个事务**里：
   - 确认任务未被取消、旧版本仍存在；
   - 写入新版本记录（继承置顶状态），删除旧版本记录；
   - 入队旧版本的高优先级 `purge`。

   检索从这一刻起只命中新版本。
4. 嵌入失败时不做任何切换，旧版本继续服务，任务显示为失败；新版本已写入的 chunk 按上一节的规则清理。
5. 替换进行中如果旧版本被移除，事务发现旧版本已不存在，就不会写入新版本，不会让已删除的文档以新版本的形式"复活"。

### 从部门移除

在请求内的**一个事务**里完成以下三步：

1. 取消该文档路径上排队中的 embed/replace 任务，给处理中的任务置取消标志（替换该文档的任务同样处理）；
2. 删除 `workspace_documents` 记录；
3. 入队高优先级的 `purge`。

请求返回时文档已不可检索。worker 随后执行 `purge`：

1. 按 `docId` 删除向量和 `document_vectors`（同时按 `document_vectors` 映射和 `docId` 列删除，确保孤儿行也被清掉）；
2. 把该工作区已存储的聊天引用中，属于该文档的条目永久改写为墓碑；
3. 如果已没有任何工作区引用该文档路径，也没有活动任务还在写它，删除对应的向量缓存。

向量删除失败时，任务按退避重试，最多 5 次。

### 从文档库删除

沿用上游的 `purgeDocument`：

- 立即删除解析后的 JSON 和向量缓存；
- 对每个引用该文档的工作区，执行上面"从部门移除"的事务。

所以所有工作区中的引用都会变成墓碑。原件的删除由 U10 补上。

## 读取侧的保证

| 读取路径 | 行为 |
|---|---|
| 检索（Web 聊天、`/v1` 聊天、OpenAI 兼容接口、vector-search、agent 记忆检索） | LanceDB provider 只返回活动文档的 chunk。表中所有 chunk 都带 `docId` 时，在向量检索内预过滤；仍有旧 chunk 时，退化为经 `document_vectors` 映射的后过滤，并多取候选以凑满 topN |
| 上下文回填 `fillSourceWindow` | 只回填活动文档的 chunk，跳过墓碑和无法归属的引用 |
| 历史记录：Web 默认线程、thread、`/v1` 聊天记录与 thread 记录、管理员聊天列表与导出 | 非活动文档的引用以墓碑 `{docId, title, deleted: true}` 返回，不带正文 |
| 已生成的回答正文 | 不改写，属于会话记录 |

## 一致性边界

- **立即生效**：删除或替换请求完成时，检索、上下文回填和历史引用都已反映新状态。
- **最终一致**：
  - 向量、已存引用的正文和缓存的物理删除，由 `purge` 任务在随后完成；
  - 期间这些数据仍在存储里，但任何读取路径都不会返回它们；
  - `purge` 的进度和失败可以在任务列表中看到。
- **并发写入**：
  - LanceDB 的写入按命名空间串行；
  - "写入文档记录"与"删除文档记录"都在 SQLite 事务内完成，所以正在进行的嵌入不会把已删除的文档写回。
- **单次尝试超时**：超时的尝试会被放弃，它的中止信号会阻止它之后的任何写入；下一次尝试开始前，会先清理同一 `targetDocId` 的残留。
- **进程重启**：
  - 处于 `processing` 状态的任务在启动时重新入队，被中断的那次尝试不计入次数；
  - 由于每次尝试前都会先清理，重启不会留下重复或孤儿 chunk（见 `tests/e2e/restart-recovery.sh`）。

## 已知限制

- U7 之前写入的 chunk 和聊天引用没有 `docId`：
  - 这类 chunk 在检索时经 `document_vectors` 映射过滤，结果依然正确；
  - 这类引用无法归属到具体文档，所以不会变成墓碑；
  - 为安全起见，带活动集合调用的 `fillSourceWindow` 不会回填这类引用。
- 墓碑只保留文档标题，不保留页码等位置信息。页码定位在 U10、U11 中处理。

## 验证

| 行为 | 测试 |
|---|---|
| 任务状态机：领取、重试退避、上限、取消、恢复、手动重试 | `server/__tests__/models/documentIndexJob.test.js` |
| worker：清理后嵌入、超时、处理中取消、替换成功与失败、最终失败后的清理、意外异常后继续处理队列、purge 的引用改写与缓存规则、purge 重试 | `server/__tests__/utils/DocumentIndexWorker/index.test.js` |
| 移除与替换的事务 | `server/__tests__/models/documents.lifecycle.test.js` |
| 真实 LanceDB 上的 `docId` 写入、按 `docId` 删除、旧表补列、活动文档预过滤与映射回退 | `server/__tests__/utils/vectorDbProviders/lance/index.test.js` |
| 墓碑与已存引用改写 | `server/__tests__/utils/helpers/chat/sources.test.js` |
| `fillSourceWindow` 只回填活动文档 | `server/__tests__/utils/helpers/chat/index.test.js` |
| 端到端：替换（AE2）、替换失败保留旧版本、read-your-delete、各历史路径的墓碑、文档库删除 | `tests/e2e/31-update-delete.test.mjs` |
| 端到端：入队、重试（AE6）、去重、不可重试失败、处理中删除 | `tests/e2e/30-indexing.test.mjs` |
| 重启恢复 | `tests/e2e/restart-recovery.sh` |
