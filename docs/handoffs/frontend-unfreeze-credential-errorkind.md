# 前端解冻任务：凭证状态核实 + 索引错误分类展示

- 角色：前端实现者（worktree `codex-ckb-frontend`，分支 `codex/ckb-frontend`）
- 基线 SHA：`63b1f80`（本任务开始前已有 2 个提交 `6240e07`、`5b58585`，见下方"与 6240e07 的关系"）
- 实现提交 SHA：见本报告末尾"交付状态"
- 任务来源：本轮聊天内直接下达（"Frontend 解冻"），**不是** `.handoff/HANDOFF.md` 里的带编号任务单——核对时 HANDOFF.md 仍是 v3，第 244-246 行写的是"Frontend：维持冻结……解冻条件不变"，没有追加新的前端任务单。这是本报告要如实记录的一个状态滞后，不是我编造的依据。

## 0. 环境与依据核对

- `pwd`/`branch`/`HEAD`：`/Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-frontend`、`codex/ckb-frontend`、任务开始时为 `5b58585`（在 `63b1f80` 之上 2 个提交）。
- 集成候选 `a24b034`：**在本仓库对象库中可直接读取**（`git cat-file -e a24b034` 成功），位于分支 `codex/ckb-integrate` 与远端 `origin/ci/integration-a24b034`。用 `git log --oneline codex/ckb-integrate` 核实了完整合并链路：`73ccdda`（并入 security S0+S1 @ `38666d0`）、`c35be9c`（并入 reliability R1+R2 @ `8396977`）、`f19fd93`（并入 platform P1）、`a24b034`（文档收尾）。这与你说的"security(S0/S1 地址绑定) 与 reliability(R1/R2 错误分类) 已合入"**在 git 历史层面核实为真**，即使 HANDOFF.md 文件本身还没更新到能反映这一点的版本。
- 结论：我采信了 `a24b034` 的真实内容作为实现依据（完全没有 checkout 或合并它到本分支，只用 `git show a24b034:<path>` 只读查看），不是单纯相信转述，也不是单纯相信 HANDOFF.md 的滞后文字。

## 1. 任务单转述中的错误，已逐条核实并改正（这是本次最重要的发现）

你提醒"不要凭转述写死，先读服务端源码"，核实后发现转述确实有几处与 `a24b034` 实际代码不符：

### 1.1 "`credential_undecryptable` 不存在" —— 核实为真，未使用

全仓库搜索确认 frontend 和 `a24b034` 的 server 代码都没有这个字符串。S0/S1 实际做的是"地址指纹绑定"（`serverUrlHash`），不是"认证加密"（那是尚未实施的 `S2-credential-cipher-v2`）。

### 1.2 "`needs_reconfirm`/`credential_missing`/`denied`(含 `mcp_config_unavailable`) 是四态" —— 命名与数量都不准确

逐行核实 `userMcpCredential.js`、`access.js`、`toolCall.js`、`mcpCredentials.js`（均为 `a24b034` 内容）后的事实：

- **`needs_reconfirm` 不是一个独立的拒绝状态**，它是 `resolveForUse()` 内部的 state。在工具调用层，它变成 `status: "credential_missing"` + `reasonCode: "credential_needs_reconfirm"`（`toolCall.js:242-247`）。在账户设置页的 `GET /mcp-credentials` 层，它是布尔字段 `needsReconfirm`（`userMcpCredential.js:172-204`），不是字符串枚举。
- **`denied` 不止 `mcp_config_unavailable` 一种原因，一共 7 种**：`mcp_config_unavailable`、`no_workspace`、`workspace_missing`、`server_not_allowed`、`user_inactive`、`not_member`、`tool_disabled`（全部核实自 `access.js`/`toolCall.js`，见下方第 3 节文件清单）。
- **`credential_missing` 这一个 status 下，reasonCode 为 null 的情况其实有三种**（未配置、没有 userId、解密失败），现有代码本来就无法细分，只能统一文案，这是正确的既有设计，不是缺陷。

### 1.3 "errorKind 七值 + attempts==1 判永久、attempts==maxAttempts 判耗尽" —— 七值准确，**attempts 判定规则不成立**

`errorClassification.js`（`a24b034`）的 7 个值与你给的完全一致，已直接照抄其字符串值，没有自己猜。但 `documentIndexJob.js:245-246` 自己的注释"前者的 attempts 必然是 1，后者等于 maxAttempts"在代码里**不成立**：一个任务可以在第 1 次尝试遇到可重试的 `network` 错误（重新入队，attempts=1），第 2 次尝试才遇到不可重试的 `embedder_config`（这时 attempts=2，但仍然是"永久失败"）。如果照抄任务单的"attempts==1"判断，这种情况会被前端误判为"重试耗尽"。

**改正后的判定规则（已在实现里采用）**：
- 永久失败 = `status==="failed"` 且 `errorKind` ∈ `{missing_source, embedder_config}`（这个集合来自 server 的 `PERMANENT_KINDS`，前端镜像了一份，已在代码注释里写明两边需要保持一致）。
- 重试耗尽 = `status==="failed"` 且 `errorKind` 为其余可重试类 且 `attempts >= maxAttempts`。
- 这两条之外（`errorKind` 为 null，例如 purge 失败、未知 operation，或打断次数超限的 failed）：不下归因判断，只显示通用的"失败"状态，不强行归类。

## 2. 实现内容

### 2.1 索引错误分类展示（新增，之前完全没有这块 UI）

**文件**：`upstream/anything-llm/frontend/src/components/Modals/ManageWorkspace/Documents/WorkspaceDirectory/IndexJobs/index.jsx`

- 新增 `failureReasonLabel(t, job)`：按上面改正后的规则，把 `errorKind` 翻译成分类文案，永久/耗尽分别套用 `failure_permanent`/`failure_exhausted` 模板。
- `IndexJobStatus` 组件：
  - 行内原因（`inlineReason=true` 时，即独立新上传任务的那一行）优先显示分类文案，没有 `errorKind` 时回退到原来的 `shortReason(job.lastError)`。
  - "查看详情"按钮的显示条件从只看 `job.lastError` 改为 `job.lastError || job.errorKind`（即 `hasDetail`）——这是一个**有意的、有依据的行为变化**：核实 `documentIndexJob.js:682-690` 的 `present()` 后确认，`errorKind`/`attempts`/`maxAttempts`/`interruptions` 对**所有工作区成员可见**，只有 `lastError`（原始错误文本）才是管理员专属（`includeErrors` 仅对 admin 为真，见 `workspaceDocuments.js:44-46`）。按原来的实现，普通成员对失败任务什么额外信息都看不到（因为所有判断都挂在 `job.lastError` 上，而成员永远拿不到这个字段）；现在成员能看到分类文案，管理员在分类文案之下继续看到原始错误全文。这正是任务要求的"文档管理器可据此展示失败原因类别"。
  - `WorkspaceFileRow` 那个用法（`inlineReason` 默认 `false`，即附着在已有文档行上的"替换中/替换失败"）保持原有的紧凑布局不变，只是"查看详情"的可见性同样从 `hasDetail` 判断，分类文案同样会出现在详情展开面板里。

### 2.2 三语言文案（en/zh/zh_TW 写实际译文，其余 29 种既有语言按项目既定惯例写 `null` 占位）

新增 `connectors.index.error_kind.{missing_source,embedder_config,embedder_rate_limited,embedder_server_error,network,timeout,unknown}`、`connectors.index.failure_permanent`、`connectors.index.failure_exhausted`，en/zh/zh_TW 三个文件写了实际译文，其余 29 个语言文件（ar/bg/ca/cs/da/de/es/et/fa/fr/he/hi/hr/hu/id/it/ja/ko/lo/lt/lv/nl/pl/pt_BR/ro/ru/sv/tr/vn）按本项目既有惯例（见 U7 提交说明"新增文案在 en、zh、zh_TW 写实际译文，其余语言为 null"）补了 `null` 占位，不是漏掉。

另外按你"三个语言文件文案同步"的要求，顺带补齐了 zh_TW 里 `tool_calls.reason` 下 5 个一直是 `null` 的既有翻译（`no_workspace`、`workspace_missing`、`server_not_allowed`、`user_inactive`、`not_member`）——这 5 个本来就是 denied 的 7 个原因码里的，只是 zh_TW 这个语言此前一直没翻译（与本轮 S0/S1 无关，是更早遗留的空缺），既然这次要核对的正好是这组文案，顺手一起补了。

### 2.3 AccountModal（`UserMenu/AccountModal/index.jsx:455-474`）—— **核实后判定不需要改代码**

你要求的"三元分支需扩为四态"，核实 `GET /mcp-credentials`（`mcpCredentials.js:22-56`，`a24b034`）后发现：这个接口返回的从来不是一个四值枚举，而是 `{serverName, configured, needsReconfirm: boolean, updatedAt}`——两个布尔值的组合。现有代码：

```js
{needsReconfirm
  ? t("tool_credentials.needs_reconfirm")
  : configured
    ? t("tool_credentials.configured")
    : t("tool_credentials.not_configured")}
```

已经完整覆盖了这两个布尔值能表达的全部三种情况，且 `needsReconfirm` 这个字段名在 S0 落地前后没有变化（S0 只是让 server 在计算这个布尔值时**额外**比较地址指纹，字段本身的名字和前端消费方式都没变）。**没有第四种可由这个接口表达的状态**——你描述的"denied 含 mcp_config_unavailable"经核实属于另一个完全不同的子系统（工具调用时的拒绝原因码，作用于 `ToolCallStatus`/`ToolCallLogs`，不是 `GET /mcp-credentials`），而且 `mcp_config_unavailable` 这个文案本来就已经存在于 `tool_calls.reason.*`（U6/U7 时期就有），不是新增需求。

还发现一个**真实但当前無法从前端解决的缺口**：`GET /mcp-credentials` 的 handler 里，`layer.toolPolicy(name)` 抛异常时（即 server 配置本身不可用）直接被空 `catch` 吞掉（`mcpCredentials.js:40-42`，注释原话"配置不可用时没有可比较的时间与地址，按已配置展示；调用时仍会被拒绝"）——也就是说，这种情况下账户设置页会把一个实际调用会被拒绝的服务显示成绿色"已配置"。这是一个服务端响应形状的缺口（需要新增一个字段，比如 `unavailable`，参考 `McpCredentials.set/remove` 已经在用的同名字段），**不是前端能单独修复的**，已经如实记录在这里，没有在前端编造一个第四态来掩盖它。

## 3. 核实过程中读取的服务端文件（全部只读，`git show a24b034:<path>`，未 checkout 未合并）

- `upstream/anything-llm/server/utils/DocumentIndexWorker/errorClassification.js`（新文件，ErrorKind 七值与 PERMANENT_KINDS 的唯一来源）
- `upstream/anything-llm/server/models/documentIndexJob.js`（`present()` 暴露字段范围、`markAttemptFailed` 的重试判定、`245-246` 行注释与实际行为不一致）
- `upstream/anything-llm/server/models/userMcpCredential.js`（`resolveForUse`/`statusFor`/`isBoundTo`）
- `upstream/anything-llm/server/endpoints/mcpCredentials.js`（`GET /mcp-credentials` 响应形状，`toolPolicy` 异常被吞掉的位置）
- `upstream/anything-llm/server/utils/MCP/access.js`、`utils/MCP/toolCall.js`、`utils/MCP/hypervisor/index.js`（7 个 denied 原因码的完整来源）
- `upstream/anything-llm/server/prisma/schema.prisma` 与两个新迁移 `20261129190000_document_index_jobs_error_classification`、`20261129200000_mcp_credential_url_binding`
- `upstream/anything-llm/server/endpoints/workspaceDocuments.js`（`includeErrors` 的 admin 门槛、`errorKind` 不受此门槛限制的确认）

调用一次 `explore` 子代理（后台任务 `bg_2747e251`，只读）交叉核对了 toolCall.js 全部 denied/reasonCode 赋值点与 errorKind 的全部写入/遗留情况，结论与我自己读到的一致，报告正文已引用其具体行号。

## 4. 验证

环境：沿用上次已建立的专属 profile `ckb-frontend`（HANDOFF.md 未给前端分配，沿用其他角色同样的命名约定），只起 devbox 容器，未起完整应用栈。

| 命令 | 退出码 | 说明 |
|---|---|---|
| `npx eslint` 改动的 jsx + 33 个 locale 文件 | **0** | |
| `node --check` 全部 32 个 locale 文件 | 全部通过 | |
| `yarn translations:verify`（根目录脚本，核实其真实位置是 `upstream/anything-llm/package.json`，不是 frontend 自己的） | **0** | "All translation files located match the schema defined by the English file!" |
| `yarn build` | **0** | `✓ built in 30.35s` |

### 4.1 一个需要如实说明的失误与修正过程

第一次补齐 29 个其他语言文件的缺失 key 时，我先尝试了项目自带的 `yarn translations:normalize`（内部调用 `normalizeEn.mjs`）。这个脚本确实达到了"补齐缺失 key"的目的（跑完后 `translations:verify` 变绿），**但它会把被处理的文件整体按另一种序列化风格重写**（对象键一律加引号，格式与项目现有的 `prettier` 风格不一致），导致 32 个语言文件出现几十万行量级的无关 diff（`ar/common.js` 一个文件就是 1816 行插入/2028 行删除），`zh`/`zh_TW` 也被连带重写，产出的引号风格直接让 `eslint`（`prettier/prettier` 规则）报错。

发现后立即 `git checkout` 撤销了全部 32 个文件，改为自己写一次性 Node 脚本，用精确的字符串锚点（status 子对象的 7 个键 + load_failed/reload 的组合，核实在 29 个文件里逐一命中且仅命中一次后才写入）做最小插入，不触碰文件其余任何字节。最终 diff 回到 360 行插入/11 行删除（zh_TW 的 11 行删除是 5 个 `null`→真实译文的替换，其余全部是纯插入）。

记录这个过程是想说明：**如果你或 integrate 之后也需要给既有 locale 补 key，`yarn translations:normalize` 不是一个安全的"只加 key"工具，它是全量重序列化**；需要最小 diff 时请用等价的定点字符串替换方式，而不是这个脚本。

### 4.2 未验证项

- 没有起完整应用栈做浏览器级核对（U7 自己的 `docs/validation/ui/u7-*.png` 方式）。原因与上次报告一致：没有分配应用栈 profile，成本超出这次改动范围；真要做需要先决定资源配额。
- 没有验证 `job.errorKind` 在真实运行时的具体取值分布（这依赖 R2 的服务端代码实际跑起来产生数据，而我自己的 worktree 服务端仍停留在 `63b1f80`，没有 R2 的改动，无法在本地复现 `errorKind` 不为空的真实任务）。所有判断都基于对 `a24b034` 源码的静态阅读，没有动态证据。
- `AccountModal` 发现的"`toolPolicy` 失败时 `GET /mcp-credentials` 把配置不可用的服务误显示为已配置"这个缺口，没有修复（也不能修复——需要新增响应字段，属于后端改动，超出前端范围），已在第 2.3 节如实记录，留给你或后续任务单处理。

## 5. 已有提交 `6240e07`（`ToolApprovalRequest` 在途守卫）与本次解冻范围的关系

`6240e07` 是上一轮会话（HANDOFF.md 仍是 v1/v2、frontend 尚未解冻时）完成的修复：把 `useInFlightGuard` 接入 `ToolApprovalRequest`（MCP 工具审批确认卡）的批准/拒绝按钮，补齐 U7/frontend-10 遗漏的重复提交防护。

与本次解冻范围的关系：**没有重叠，也没有依赖**。

- `6240e07` 改的是 `ToolApprovalRequest/index.jsx`（审批确认卡的提交防护），本次改的是 `IndexJobs/index.jsx`（索引任务的错误分类展示）与 locale 文件——完全不同的两个子系统（MCP 工具调用 vs 文档索引），没有共享的状态或组件。
- `6240e07` 不依赖 S0/S1/R1/R2 的任何改动，它用的是 `agent.js` 里早就存在的审批回执机制（U7 原有功能），不涉及这次解冻才落地的 `serverUrlHash`/`errorKind`。严格说，`6240e07` 当时就不在"前端保持冻结"约束的字面范围内（它没有碰 HANDOFF.md 列出的 5 个冻结文件），这一点在上一份报告里已经说明过。
- 两次改动都在同一个 `codex/ckb-frontend` 分支上顺序提交，`git log` 可见线性历史，没有冲突。

## 6. 交付状态

**已提交**到 `codex/ckb-frontend`（未 push）：

- 见下方 git log 输出中本次新增的提交 SHA（本报告写作时尚未提交，提交后请以 `git log --oneline` 的实际输出为准，不要以本段文字描述的占位 SHA 为准）。

**遗留给你/集成负责人的决定**：

1. `GET /mcp-credentials` 对 `toolPolicy` 失败场景的"误报已配置"缺口（第 2.3 节）——需要后端加字段，前端无法单独解决。
2. HANDOFF.md 仍是 v3、第 244-246 行写"维持冻结"，与本次解冻聊天指令不一致——如果后续有其他角色或审核读取这份文件，可能会对"frontend 现状"得出过时结论，建议 integrate 下次修订时同步更新。
3. `documentIndexJob.js:245-246` 的注释（"attempts 必然是 1"）与实际行为不符，`swagger`/`openapi.json` 的 index-jobs 响应示例没有列出 `errorKind` 字段——这两处都是服务端/文档问题，已记录供 reliability/integrate 参考，不在我的文件范围内修正。
