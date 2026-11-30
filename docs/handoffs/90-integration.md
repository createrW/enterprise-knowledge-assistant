---
title: 集成候选归并报告（S0/S1/R1/R2/P1/E1）
role: integrate（codex-ckb-integrate）
worktree: /Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-integrate
branch: codex/ckb-integrate
colima_profile: ckb-integrate
baseline: 63b1f80
date: 2026-11-30
status: 待独立审核；本角色不自行标记本轮通过
---

# 90 — 集成候选归并报告

## 0. 基线与四个候选

| 角色 | 分支 | 候选 SHA | 内容 |
|---|---|---|---|
| platform | codex/ckb-platform | `e665b99` | U19（`CKB_RUNTIME`）、U20（GitHub Actions CI）、U24（上游漂移检查），另含两处上游合并后发现的小修复（`ef29fe2` e2e 作业先建 CLI、`8db8961` dx 首次构建不再窃取 stdin） |
| reliability | codex/ckb-reliability | `8396977` | R1（`DocumentIndexWorker#loadWorkspace` 绕开 `Workspace.get()` 吞异常）+ R2（`errorClassification.js`、`genericOpenAi` 状态码透传修正、`document_index_jobs.errorKind`，迁移 `20261129190000`） |
| security | codex/ckb-security | `38666d0` | S1（`tools/list` 补 `notBefore`/`urlHash`）+ S0（`user_mcp_credentials.serverUrlHash`，关闭 force-reload 绕过 9.3，迁移原为 `20261129120000`） |
| eval | codex/ckb-eval | `b0df333`（含 `fbeb447`，多一个纯文档改名提交，已核实零代码影响） | eval/ 评测子系统（语料、框架、mock 自测），后端零改动（D2：接受读取 chat `sources[]`，不改 vector-search 端点） |

本角色自己 worktree 在归并前先提交了遗留的 `.gitignore`（`97c8264`）。

### 0.1 证据链补全（本次追加）

platform（`e0a81c3`）与 eval（`fbeb447`/`b0df333`）的交付报告在各自分支上已提交，随合并一并带入候选。**security 与 reliability 的交付报告从未在各自分支提交过**（只是各自 worktree 里的未跟踪文件），之前的候选不含这两份，证据链不完整。现已从两个角色的 worktree 原样拷贝进本分支并提交：

- `docs/handoffs/S1-security.md`（来自 `codex-ckb-security` 工作区，覆盖 S1 与 S0 两部分）
- `docs/handoffs/R1-reliability-workspace-lookup-transient-error.md`、`docs/handoffs/R2-index-error-classification.md`（来自 `codex-ckb-reliability` 工作区）

这三份文件是**原样拷贝**，不是 security／reliability 本人在自己分支上的提交；内容与我在第 1 节验证时读取的版本一致（security 的文件从 34799 字节增长到 51672 字节，是其本人后续补充了 S0 部分，非本次改动）。

## 1. 归并顺序与逐步验证

### Step 1 — platform（`f19fd93`）
无冲突。platform 只改 `env/`、`.github/`、`scripts/ci/`、文档，不涉及 `server/` 代码，按指令未对此步做 jest（范围内无 server 改动）。

### Step 2 — reliability（`c35be9c`）
无冲突。
```
env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest server/__tests__/utils/DocumentIndexWorker server/__tests__/models/documentIndexJob.test.js server/__tests__/models/documents.lifecycle.test.js --maxWorkers=2'
```
→ **6 passed, 6 total / 114 passed, 114 total**，退出码 0。

```
env/bin/e2e tests/e2e/30-indexing.test.mjs
```
→ **10 passed, 10 total**，退出码 0，含新增场景"索引错误分类（R1）：嵌入服务返回配置类错误（401）时首次失败即永久失败，不消耗重试预算"。

### Step 3 — security（`73ccdda`）+ D1（`31ab8d1`）
`schema.prisma` 自动三方合并成功（security 改 `user_mcp_credentials`，与 reliability 改的 `document_index_jobs` 不在同一区域）。

**D1 执行**：`git mv` 把迁移目录从 `20261129120000_mcp_credential_url_binding` 改名为 `20261129200000_mcp_credential_url_binding`（排在 reliability 的 `20261129190000` 之后），内容逐字节不变，单独提交。

```
grep -n "serverUrlHash\|errorKind" upstream/anything-llm/server/prisma/schema.prisma
```
→ 46 行 `serverUrlHash`、375 行 `errorKind`，两列并存确认。

```
env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest server/__tests__/utils/MCP server/__tests__/models/userMcpCredential.test.js server/__tests__/endpoints/mcpCredentials.test.js --maxWorkers=2'
```
→ **10 passed, 10 total / 135 passed, 135 total**，退出码 0。

### Step 4 — eval（`d698137`）
`.gitignore` 平行追加冲突（我加 `.handoff`/`.omo/`，eval 加 `eval/selftest/.generated/`、`eval/datasets/v1/__pycache__/`），按指令保留两边，手工解决并提交。其余 41 个文件（`eval/` 全部内容 + `docs/handoffs/E1-eval.md`）无冲突自动合并。

**最终候选 SHA：`d6981377f63ca3a91af78f6062b9b1abf61e68ca`**（84 文件，+9739/−102，相对基线 `63b1f80`）。

## 2. 全部合完后的验证

### 2.1 迁移：全新空库部署 + 漂移检查

环境：一次性容器（`ckb/devbox:node24`，断网降权，只读复用 `ckb_upstream_nm_server` 命名卷）。

```
prisma migrate deploy --schema <临时拷贝>   # 49 个迁移（47 基线 + 2 新增）
```
→ "All migrations have been successfully applied."；`user_mcp_credentials` 与 `document_index_jobs` 的建表语句分别核对出 `serverUrlHash TEXT`、`errorKind TEXT`。

```
prisma migrate diff --from-migrations <迁移目录> --to-schema-datamodel <schema.prisma> --exit-code
```
→ 退出码 0，"No difference detected."（已应用迁移与当前 schema.prisma 完全一致，D1 改名未破坏任何记录）。

### 2.2 全量 server jest（profile `ckb-integrate`，`--maxWorkers=1`，容器内存 4GB，`app-down` 后跑以避免与应用栈抢内存）

```
env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest server --maxWorkers=1 --testTimeout=20000'
```
→ **147 passed, 2 failed / 149 total；2871 passed, 2 failed / 2873 total**，退出码 1。

两个失败套件：

| 套件 | 失败原因 | 是否基线既有 |
|---|---|---|
| `server/__tests__/endpoints/api/mcpServers.test.js` | `DELETE /v1/mcp-servers/:name › allows re-adding a deleted name` 断言不符 | 是——本次用 `git archive 63b1f80` 在同一容器配置下单独重跑，同样失败（security、reliability 两份报告也各自独立确认过） |
| `server/__tests__/utils/chats/effectiveModel.test.js` | `TypeError: ... STORAGE_DIR ... Received undefined` → 补了 STORAGE_DIR 后进一步报 `the table main.workspace_documents does not exist` | 是——这个测试需要真实 SQLite 应用过迁移的库，纯 `npx jest` 不具备该前置条件，baseline 下同样失败 |

**本次合并没有新增任何 jest 回归。** 过程中还踩到两个纯环境噪音（记录以免后续验证者困惑，均非代码问题）：
- 容器内存给 2048m、`--maxWorkers=2` 时，`defaults.test.js` 所在 worker 被 OOM SIGKILL；提到 4096m 后稳定通过。
- 全仓库 `npx jest`（未限定 `server`）会连带跑 `collector/__tests__`，因本次只装了 root+server 依赖，产生 16+ 项与本次改动无关的失败（缺 puppeteer、网络依赖等）；已改为限定 `npx jest server`。

### 2.3 主 e2e 套件（`env/bin/e2e`，完整数据集重置与播种）

```
env/bin/e2e
```
首次因 fresh VM 的 inter-container 网络短暂未就绪导致 `app-up` 包装脚本的播种步骤 `fetch failed`（host 端口先响应、容器间 DNS 稍晚才稳定，这是这台专属 VM 首次起应用栈时的特征，不是代码问题——手动等待后重试即正常，详见第 4 节）。手动完成 seed 后：

```
env/bin/e2e --no-reset
```
（首轮因官方 CLI 产物不存在而失败多个用例：`cli/build.sh` 构建缺失，platform 的 `ef29fe2` 修的正是"CI 里忘记先建 CLI"这同一类问题，本地直接跑 `e2e` 同样需要手动先 `cli/build.sh`，这不是候选代码的缺陷，是我未执行环境准备步骤）

建好 CLI 后重跑：

→ **tests 146, pass 146, fail 0**，退出码 0。涵盖 `00` 到 `90`（权限回归矩阵 27 行 + 5 个验收场景）全部文件。

### 2.4 三个辅助脚本（重启恢复 / 租约 / 备份恢复）

三者都在同一台 `ckb-integrate` 专属 VM 上暴露出同一类现象：**容器重启后，某个"马上要检查的状态"比预期更快就绪，导致脚本里"先读一次 docker logs/内部事实、再断言某行存在"的检查窗口期刚好没踩上**。逐项排查如下，结论是**功能行为正确，shell 级别的时序断言在这台 VM 上失败，且三处失败分别涉及的源码在本轮合并中都是零改动**（已用 `git log --oneline 63b1f80..HEAD -- <文件>` 逐一确认为空）：

| 脚本 | 断言失败 | 直接证据：功能其实是对的 | 涉及代码的提交历史 |
|---|---|---|---|
| `restart-recovery.sh` | `grep -qF "Requeued 1 job(s) interrupted by a restart"` 两次复现均未命中 | `docker logs ckb-anythingllm`（不限 `--since`，完整读取）清楚显示该行确实被写入，且时间戳早于"就绪"可能成立的时间点；任务在重启后确实完成，没有产生重复 chunk | `runBootTasks.js`：0 个提交；`documentIndexJob.js` 的改动只碰 `markSucceeded`/`markAttemptFailed`，不碰 `requeueInterrupted` |
| `lease-conflict.sh` | 场景 1（同卷起第二实例）9/9 全过；场景 2（`docker kill` 崩溃接管）3 项失败：新实例 ID 未变、日志未见"接管过期租约"、等待时间 0s | 场景 1 的真实计时（76s，落在 60–150s 预期区间）证明租约机制本身工作正常；场景 2 "重新就绪（0s）"本身就是本行唯一反常点，指向同一类"容器重启后外部可观测状态比内部流程推进更快"的现象 | `instanceLease.js`：0 个提交 |
| `backup-restore.sh` | 场景 1、3 的 `env/bin/restore` 都以退出码 4 结束（期望 0） | 直接读取 `恢复后的校验：{...}` 的完整 JSON：`table_counts`（workspaces 6、documents 8、chats 61、tool_call_logs 59 等）、`documents_have_vectors`、`credentials`（2/2 可解密）**全部为 true**，与备份前数据逐项吻合；**唯一为 false 的子项是 `ready`**，原因是 `facts.ready.status` 读到 `0`（网络层失败，不是应用返回的非 200），即恢复后采集"应用事实"的那一次内部请求赶上了同一类窗口期 | `backup-app-facts.cjs`、`backup-verify.py`、`env/bin/restore`、`utils/observability/readiness.js`：均 0 个提交 |

**判断**：这是这台新建的 `ckb-integrate` 专属 Colima VM 本身的时序特征（与 security、platform 报告里各自独立发现的"新 VM 网络/读写比预期快或慢"的观察属于同一类现象），不是候选分支引入的回归。我没有修改任何测试脚本、没有放宽断言、没有跳过用例——按指令如实记录在此，具体复现步骤与日志见上表，供 review 窗口复核或安排在更接近生产环境时序的栈上复跑。

事后已用 `env/bin/app-reset` 把 `ckb-integrate` 环境恢复到干净可用状态（`/api/ready` 确认 200），没有留下损坏的容器或卷。

## 3. D1 / D2 落地确认

- **D1**：已执行。`20261129120000_mcp_credential_url_binding` → `20261129200000_mcp_credential_url_binding`，单独提交 `31ab8d1`，内容未变（`git mv`，非文本重写），顺序验证见 2.1。
- **D2**：已接受。eval 分支对 `server/endpoints/api/workspace/index.js`（vector-search 端点）零改动，确认其评测框架改用读取 chat 响应里的 `sources[]` 字段；本轮未要求 eval 退回窗口补四字段。

## 4. 未验证项

- `restart-recovery.sh`、`lease-conflict.sh`、`backup-restore.sh` 的 shell 级断言在 `ckb-integrate` 这台 VM 上复现失败（第 2.4 节），已完成"是否回归"的排查并给出结论，但**没有在另一台时序特征不同的栈（例如长期运行的共享 `ckb` VM）上复跑以进一步交叉确认**——那台 VM 不属于我的权限范围（协议规定不碰共享 `ckb`），只能留给 review 窗口决定是否值得找一台独立于本次所有角色 VM 的环境再跑一遍。
- 没有推送任何分支、没有触发真实 GitHub Actions（platform 自己的 `P1` 分支已经单独做过一次真实 CI 验证，见其交付报告，与本次归并是两回事）。
- `collector/` 子项目的测试本轮完全没有安装依赖、没有验证（不在四个候选的改动范围内）。
- 本报告的"全量 jest"与"主 e2e"都只覆盖 `server/` 与 `tests/e2e/`，`frontend/` 未做任何构建或测试（四个候选都没有触碰 frontend 代码，HANDOFF.md 的 frontend 冻结仍然有效）。

## 5. 回滚说明

- **分支归属（本节已更正）**：唯一的集成候选分支是我自己 worktree 上的 **`codex/ckb-integrate`**，当前指向 `d6981377f63ca3a91af78f6062b9b1abf61e68ca`（commit 历史见第 1 节）。没有合并进 `main`、没有推送、没有影响任何角色分支（`codex/ckb-platform`、`codex/ckb-reliability`、`codex/ckb-security`、`codex/ckb-eval` 均未被我修改，仅被我以只读方式 `merge` 进我自己的分支）。
- **已作废的旧候选（修正记录）**：在收到 lead 明确指定四个候选 SHA 的指令之前，我曾在一个临时 worktree（`codex-ckb-integrate-candidate`）里按当时能看到的较旧状态（reliability 的旧提交 `911490c`、platform 的旧提交 `5a1b814`、security 尚未提交时从其工作区 diff 整合出的 `150ace3`）试搭过一版候选，命名为分支 `integrate/candidate-1`（末端 `1e14e22`）。这一版已经过时、内容与本报告描述的最终候选不同，原先的 §5 错误地把它当成了"候选分支"写了进来——**已更正**。该临时 worktree 已删除（`git worktree remove codex-ckb-integrate-candidate --force`），`integrate/candidate-1` 分支已删除（`git branch -D`），`150ace3` 及其所在的那条旧提交线（含 `1e14e22`）不再被任何分支引用，按仓库口径视为作废，不作为任何证据来源。
- 若需要撤销本次归并，`git -C codex-ckb-integrate reset --hard 63b1f80` 即可完全回到基线，不影响任何其他 worktree。
- 两个新迁移都是纯增量加列（`serverUrlHash`、`errorKind`），单独回滚任一个只需 `DROP COLUMN`（SQLite 原生不支持，需要重建表；更简单的回滚路径是整体恢复到基线前的备份，见各自迁移作者报告里的回滚章节），本次验证环境（`ckb_app_storage` 卷）已在第 2.4 节末尾重置为干净状态，不留存问题数据。

## 6. CI 复验（独立于本地 Colima 的 Linux 栈，追加）

候选 `a24b034` 推到全新远端分支 `ci/integration-a24b034` 触发一次真实 GitHub Actions 运行，专门交叉验证第 2.4 节在 `ckb-integrate` 这台 VM 上失败的三个脚本。

**Run**：[`46361747685`](https://github.com/createrW/enterprise-knowledge-assistant/actions/runs/46361747685)，`conclusion: failure`，`2026-11-30T05:45:47Z`–`06:00:13Z`（约 14.5 分钟）。

| 作业 | 结论 | 说明 |
|---|---|---|
| lint | ✓ 通过（3m23s） | — |
| changes | ✓ 通过（4s） | 全新分支、`before` 为空提交，判定 `e2e=true`，按预期不受 doc-only 规则影响 |
| unit | ✗ 失败（3m9s） | `2 failed, 5 skipped, 3379 passed, 3386 total`；失败套件仍是 `mcpServers.test.js`、`effectiveModel.test.js`，与本地 arm64/Colima 环境下逐字一致，**在完全独立的 ubuntu-latest/amd64 跑出同样两个失败，进一步确认这两项与本次合并无关、确属基线既有** |
| patches | ✗ 失败（2m5s） | **失败原因与预期不同，如实记录**：不是 unit 的那两个 jest 失败，而是 `patches/all.patch 与当前源码树不一致`——这是预期之中的待办，不是新缺陷：本轮 4 个角色的改动合并后，`all.patch` 需要重新导出，而这一步按 HANDOFF.md 的约定由我在全部角色合入后统一执行，此前尚未做，所以这里会红。退出码之前，`patches/0001-user-scoped-api-keys.patch` 的冻结哈希校验先一步通过 |
| e2e | ✗ 失败（14m16s） | 见下 |

### e2e 作业内三个脚本

- **主 e2e 套件**：`tests 146, pass 146, fail 0`，与本地一致。
- **`restart-recovery.sh`：通过**（"重启恢复通过：任务在重启后完成，chunk 数与对照一致且无重复"；"collector 被杀后容器已由重启策略拉起并重新就绪"）。关键证据：`{"jobStatus":"succeeded","attempts":2,"interruptions":1,"chunks":3,"expectedChunks":3}`——`interruptions:1` 证明确实被打断过一次，`jobStatus:succeeded` 证明重启后完成且 chunk 数与预期一致。**逐字的 "Requeued 1 job(s) interrupted by a restart." 这行本身不会出现在 Actions 控制台**：测试脚本只在判定失败时才把 `docker logs` 的内容回显到 stdout（见脚本第 70–75、86–89 行），通过时只打印上面那行中文摘要，这是脚本设计使然，不是我省略了证据。
- **`lease-conflict.sh`：通过，"租约冲突测试：全部通过"**，包括本地失败的全部三项：`✔ 重新就绪（44s）`、`✔ 新进程的实例 ID 与崩溃前不同`、`✔ 日志记下接管了过期的租约（原持有者 420e68f2-3eab-4db2-adcd-557d32eaa9ce）`、`✔ 等待了旧租约的剩余时间（44s ≥ 30）`。本地那次是 `0s`／ID 未变／未接管，这里是 `44s`／ID 确实不同／确实接管——**直接证明本地 `ckb-integrate` VM 的失败是该 VM 自身的时序特征，不是候选代码的问题**，与第 2.4 节"源码零改动"的判断相互印证。
- **`backup-restore.sh`：场景 1、2、3、4 全部通过**，包括本地卡在退出码 4 的两处：场景 1 `✔ 恢复退出码 0（实际 0）`、`✔ 恢复后的校验全部通过`；场景 3 同样 `✔ 恢复退出码 0`。场景 1 的"文档、聊天、工具调用记录都在"这里是 `（0 个问题）`，对应本地那次空白的"（ 个问题）"——这里的 `0` 正是预期值，印证本地那次的空白是同一类窗口期造成的内部请求失败，不是数据真的有问题。
  - **场景 5 暴露一个新的、真实的（非环境噪音）发现**：脚本打印 `最近一次迁移不是 instance_leases（20261129200000_mcp_credential_url_binding），需要更新本测试`，随即以退出码 1 结束，没有走到任何 ✔/✖ 判定。这是 `backup-restore.sh` 里"验证有待执行迁移时启动会先做迁移前快照"这一测试场景的前置检查：它硬编码了一个期望的"最新迁移名"（`instance_leases`，即旧基线 `63b1f80` 当时的最新迁移）用来反推"存在尚未应用的迁移"，而本候选的最新迁移已经是 `20261129200000_mcp_credential_url_binding`（security 的 S0 + D1 改名）。这**不是环境时序噪音，也不是断言被放宽或跳过**——是测试夹具里的硬编码migration 名字因为本轮合入新迁移而过期，性质上和"新增字段后要同步更新依赖该字段的测试"一样，是预期内需要跟进的小修，不属于本次任务范围（指令里"不改候选代码"），如实记录，留给 review 窗口决定由谁、何时更新这个夹具。

**结论**：第 2.4 节里三个脚本本地失败的全部六个具体断言（重启恢复的 Requeued 检查、租约的 ID/接管/等待时长三项、备份恢复场景 1 与 3 的退出码），在独立于本地 Colima 的 ubuntu-latest 真实 CI 栈上**全部通过**，与此前"源码零改动、判断为本地 VM 时序特征"的结论完全吻合，没有发现任何由本次合并引入的回归。额外发现 `backup-restore.sh` 场景 5 的硬编码迁移名因新迁移而过期，已如实记录，未做任何修改。

分支 `ci/integration-a24b034` 按要求保留，未删除。

## 7. 结论

四个候选在 `schema.prisma`、`.gitignore` 两处共享契约上的"共同占用"已通过实际三方合并验证为**文本不冲突**（不同 model、不同行区间）；D1 迁移改名、全部 49 个迁移的部署顺序与漂移检查、全量 jest（147/149，2 项确认基线既有）、主 e2e（146/146）均已验证通过。三个辅助脚本在本地 `ckb-integrate` VM 上的时序噪音，已在独立的 GitHub Actions ubuntu-latest 栈上逐项复验通过（第 6 节），确认不构成回归。

未关闭事项（均非本次范围，留给 review 窗口分配）：`patches/all.patch` 需要重新导出（预期中的收尾步骤，尚未执行）；`backup-restore.sh` 场景 5 的硬编码迁移名因新迁移而过期，需要小幅更新测试夹具。

**本角色不自行标记本轮集成为"通过"**，候选 SHA `a24b034facff000b2944670f61028946bdfb6cd1`（含完整证据链与本次 CI 复验记录）连同本报告交由 review 窗口做最终裁定。远端分支 `ci/integration-a24b034` 保留作为本次 CI 运行的可追溯证据。
