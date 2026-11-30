---
title: 集成负责人初始化交接报告
task_id: 00（HANDOFF.md 初始化，不对应计划中的 U 编号）
role: integrate
date: 2026-11-29
baseline: 63b1f80
---

# 00 — 集成负责人初始化

## Ask

用户要求：作为集成负责人，先初始化/核对共享的 `.handoff/HANDOFF.md` 与小任务单；归纳历史决定但逐条以当前源码验证；明确未提交修改归属；选择已提交且不含秘密的统一基线 SHA（不得靠 stash/reset/全量提交制造"干净"假象）；独占更新共享 HANDOFF.md、任务分配与契约，分配共享 schema、迁移编号、依赖 lockfile、`server/index.js`、`all.patch` 的唯一 owner；安排 security 的"凭证发现"（任务 S1）与 reliability 的"索引错误分类"（任务 R1）两项独立修复，platform 准备环境/CI，eval 准备评测集；S2/S3 等按契约与依赖顺序推进；frontend 等状态机明确后再动；只有我本人在授权测试栈内串行跑集成 E2E/迁移/恢复。

## 做了什么（交付物）

1. **`.handoff/HANDOFF.md`**（物理位于 `company_know_base/.handoff/`，经符号链接对全部 `codex-ckb-*` worktree 可读）：326 行，初始化版本。内容包括：
   - 统一基线 SHA `63b1f80` 及核对方法。
   - `company_know_base` 根 worktree 上未提交的"计划 U14/KTD19 工具凭证认证加密"草稿的归属说明——判定为上一会话因触发每周用量限制而中断、从未提交的工作，明确要求 security 角色只能将其作为只读参考，必须在 `codex-ckb-security` worktree 内独立重新验证，不得替代当前实现与测试。
   - 共享契约清单与唯一 owner 划分：`server/index.js` 分区表、`schema.prisma`/迁移编号（已用到 `20261128120000`，为任务 R1 预留 `20261129190000`）、`server/package.json`+`yarn.lock`、`patches/all.patch`+`frozen.sha256`+导出/校验脚本、`CHANGELOG.md`。
   - **环境单例约束与协议**（本次调查中新发现、非预期的真实风险）：`env/` 工具链默认使用固定 Colima profile `ckb`、固定容器名，经实测确认当前运行中的 `ckb` profile 挂载的是 `company_know_base`（非任何角色 worktree）；宿主机仅 16 GiB 内存，已有 `ckb`（5 GiB）与无关项目 `qiyegd`（6 GiB）占用 11 GiB。为此在 HANDOFF.md 中要求每个角色使用专属 `CKB_COLIMA_PROFILE`（`ckb-security`/`ckb-reliability`/`ckb-platform`/`ckb-eval`/`ckb-integrate`）、按需使用小规格（`CKB_VM_CPUS=2 CKB_VM_MEMORY=2`）、用完即 `vm-down`，并明确"活应用栈级别的集成 E2E/迁移/恢复只由我串行执行"。
   - 任务单 **S1**（凭证认证加密与迁移，映射计划 KTD19/U14）、**R1**（索引错误分类，本轮新增，建立在已完成的计划 U4 之上）、**P1**（环境与 CI，映射计划 U19/U20）、**E1**（评测集准备，映射计划 U21 筹备部分）：每个任务单含 Goal、Requirements、允许修改的路径、明确范围边界（禁止事项）、Test scenarios、Verification 要求、交付物格式。
   - Frontend 冻结说明：核实了"写死的工具调用状态清单"实际分布在 5 组文件（`ToolCallLogs/index.jsx`、`ToolCallStatus/index.jsx`、`agent.js`、三个语言文件、`AccountModal/index.jsx`），记录解冻条件。
   - S2/S3 预告（映射计划 U16/U17，不展开）。
   - 合并与集成流程说明（角色交付后发生什么）。
2. **`.gitignore`**：新增 `.handoff`（无尾部斜杠——已验证尾部斜杠的目录专属模式匹配不到符号链接，首次写入时漏了这一点，已自查并修正）与 `.omo/`，防止跨会话编排产物被误提交。
3. 本报告文件。

## 验证

| 项 | 命令 | 结果 |
|---|---|---|
| 基线确认 | `git log -1 --oneline`（本 worktree） | `63b1f80 feat(security): 密钥启动校验、限流、跨域收紧与文档访问审计（U13）` |
| 基线未推送 | `git rev-list --left-right --count origin/main...HEAD` | `0  28`（本地领先 28 个提交，未推送，确认不含需要保密的发布前内容） |
| 基线无秘密 | 人工检查改动范围（密钥启动校验/限流/跨域/审计）与 `patches/frozen.sha256` 内容 | 只是 SHA-256 摘要，非秘密 |
| HANDOFF.md 落盘 | `wc -l /Users/zy/Project/kaifa_1127/company_know_base/.handoff/HANDOFF.md` 与经符号链接 `diff` 对比 | 326 行，两侧字节级一致 |
| `.gitignore` 对符号链接生效 | `git check-ignore -v .handoff` | `.gitignore:56:.handoff\t.handoff`（命中，确认生效） |
| 本 worktree 工作区状态 | `git status --short` | 仅 `M .gitignore`，无其他改动，`.handoff` 已被正确忽略不再出现 |
| 环境单例风险 | `docker --context colima-ckb exec ckb-devbox sh -lc 'git -C /workspace rev-parse --abbrev-ref HEAD; git -C /workspace log -1 --oneline'` | 返回 `feat/v0.2.0-production-readiness` 与 `63b1f80`，证实当前 `ckb` profile 的 `/workspace` 挂载的是 `company_know_base`，而非任何角色 worktree |
| 宿主内存 | `sysctl hw.memsize` | 16.0 GiB |

## 未提交 / 未验证项

- **本次改动（`.gitignore`）未执行 `git commit`。** 按硬性约束"未经用户明确要求不提交"处理；如需我提交，请明确指示。各专项角色在自己 worktree 内提交是其正常交付流程的一部分（已在各任务单中写明"在 `codex/ckb-<role>` 分支提交，不 push、不合并"），这与我本人是否提交是两件事。
- 未对 `company_know_base` 根 worktree 做任何改动（包括不替它清理、不替它提交、不替它跑测试），严格保持只读，符合"不修改别人的 worktree"的边界。
- 发现 `codex-ckb-reliability` 与 `codex-ckb-security` 两个 worktree 在我完成调查期间已经出现未提交改动（分别涉及 `DocumentIndexWorker/index.js` 及 `MCP/index.js` + `credentialVersion.test.js`），看起来分别与任务 R1、S1 的范围相符，这是两个角色自己 worktree 里的进行中工作，我没有查看其具体 diff 内容（不越界读取他人进行中的实现细节），仅在 `git status --short` 层面确认了文件名列表。后续按 HANDOFF.md 第 4 节的合并流程，在它们各自提交并出具 `docs/handoffs/S1-security.md`/`docs/handoffs/R1-reliability.md` 报告后再做实质性核对；如果它们的最终范围与本报告所附的任务单出现偏差，以它们届时的交付报告 + 我的合并期复核为准，不在本次初始化中强行对齐。
- `eka-audit-20261129` 容器（`ckb` compose 项目下，unhealthy，运行约 16 小时）的来源未查证，已在 HANDOFF.md 中标注"不是角色负责范围、不要碰"，但未进一步追查其产生原因；如后续发现它持续占用资源或产生干扰，需要另行处理，不在本轮范围内。
- 任务 R1 是否需要新增 `errorKind` 持久化列由 reliability 角色自行判断（已预留迁移时间戳 `20261129190000`），本报告不对此下结论。
- 未对 `codex-ckb-platform`、`codex-ckb-eval`、`feat-backend`、`feat-frontend` 做超出"读取其 git 状态/分支名"之外的内容核查（例如没有详细探查 `feat-backend`/`feat-frontend` 这两个更早期分支与本轮 `codex/ckb-*` 系列的关系）；`feat-backend`、`feat-frontend` 目前 HEAD 均与基线一致、工作区干净，本轮任务单未给它们分配新工作（frontend 明确冻结，backend 未提及，视为本轮不涉及，如后续需要会追加任务单）。

## 对其他角色的依赖 / 阻断

- 无（本次是初始化交付，不依赖任何角色先完成什么；相反，S1/R1/P1/E1 四个角色现在都已经有了可以独立开始的任务单）。

## 迁移 / 回滚影响

- 本次没有产生任何数据库迁移、依赖变更或运行时行为变化；改动仅限 `.gitignore` 一行与新增的两份 Markdown（`HANDOFF.md`、本报告），对已验证的 v0.2.0 阶段性成果（U2–U13）没有影响，无需回滚计划。

---

# 00-2 — NO-GO 复核与 HANDOFF.md v2 修订

task_id: 00（延续）
date: 2026-11-29
baseline: 63b1f80（未变）

## Ask

独立审核对本轮进展给出 NO-GO 判定：四个角色全部零提交；HANDOFF.md 的 S1/R1 任务卡与实际工作不符（实际是两项更窄的安全/可靠性修复，静态审核无缺陷）；P1/E1 核心交付缺失；安全侧有"force-reload 绕过（S-1）"这一基线既有高危缺口未关闭。要求先澄清 S1/R1 任务版本归属，并要求各角色提交固定 SHA + 在正确环境重验后再送审。

## 做了什么

1. **逐角色核实现状**：直接读取 `codex-ckb-security`、`codex-ckb-reliability`、`codex-ckb-platform`、`codex-ckb-eval` 四个 worktree 的 `git log`/`git status`/`docs/handoffs/` 实际内容，而不是只采信审核的转述。
2. **读取并抽查三份角色交付报告全文**（`S1-security.md` 364 行、`R1-reliability-workspace-lookup-transient-error.md` 208 行、`R1-platform-sre.md` 100 行），并对各自报告中声称改动的核心文件跑了实际 `git diff` 比对（`MCP/index.js`、`DocumentIndexWorker/index.js`），确认报告内容与实际代码一致，没有发现缺陷。
3. **独立定位"S-1 force-reload 绕过"**：派 explore agent 从零排查代码库里一切 force/reload/bypass 相关路径（结论：不存在身份鉴权或限流层面的绕过），同时对照 security 报告 9.3 节确认审核所指的"绕过"是**凭证版本失效机制**被绕过而非鉴权绕过——两者是不同维度，字面相似但不矛盾。判定审核的"高危"定性合理，给出了比 security 自评"中"更高的理由（重启服务不需要任何应用层鉴权，触发面比"仅管理员"更宽）。
4. **裁定任务归属（在本角色职权范围内直接拍板，不是等待用户裁定）**：
   - 接纳三项已完成工作为 canonical 交付：`S1-mcp-url-credential-consistency`（security）、`R1-workspace-lookup-transient-error`（reliability）、`P1-ci-linux-runtime`（platform，纠正其自称的"R1"）。
   - v1 原定的两项工作重新编号为 `S2-credential-cipher-v2`、`R2-index-error-classification`，避免再次撞名。
   - 新登记高优先级任务 `S0-force-reload-credential-leak`，审阅 security 报告附录 B 给出的两个修复方案后，**授权方案 1（serverUrlHash 地址指纹绑定）**，分配迁移时间戳 `20261129200000`（security 已在隔离沙箱里验证过该迁移对 47 个既有迁移无漂移）。
5. **更新环境协议**：采纳 security 验证过的"一次性容器法"（`docker run --rm`、tar 管道灌入文件、只读复用共享 `node_modules` 命名卷、断网降权）作为比"每角色一个专属 Colima VM"更轻量、不占额外内存的首选验证方式；记录了一个新的环境副作用（对不存在的 `-wt/*` 路径做 `-v` 挂载会在 VM 内留下幻影空目录，security 和 reliability 两个角色都踩到过）。
6. 把全部裁定写入 `.handoff/HANDOFF.md`（v2，`version: 2`），给四个角色各自明确的"现在需要你做什么"。

## 验证

| 项 | 方法 | 结果 |
|---|---|---|
| security 报告与实际代码一致性 | `git -C codex-ckb-security diff -- .../MCP/index.js` 与报告第 3 节代码片段逐行比对 | 一致，`policy` 快照 + `notBefore`/`urlHash` 透传的改动与报告描述完全吻合 |
| reliability 报告与实际代码一致性 | `git -C codex-ckb-reliability diff -- .../DocumentIndexWorker/index.js` 与报告第 2 节代码片段逐行比对 | 一致，`#loadWorkspace` 绕过 `Workspace.get()` 吞异常逻辑的改动与报告描述完全吻合 |
| platform 提交内容与报告一致性 | `git -C codex-ckb-platform show --stat 1d83501 48c6146` | 一致，文件列表（`_ckb_env.sh`、`vm-up/vm-down/verify-isolation`、`.github/workflows/ci.yml`、`scripts/ci/*.sh` 等）与报告第 3 节描述吻合 |
| force-reload 端点鉴权范围 | explore agent 独立 grep + 人工核对 `mcpServers.js:13-19`、`api/mcpServers/index.js:117` | 两个端点均要求管理员身份，不构成鉴权绕过；与 security 9.3 节"凭证版本盖章被绕过"是不同维度，结论不矛盾 |
| 限流挂载范围是否有遗漏 | explore agent 核对 `rateLimits.js` 挂载点与 `/v1` 路由注册方式 | 未发现遗漏，登录失败分支均计数 |
| S0 迁移安全性 | 采信 security 报告附录 B.3 的 5 项检查结果（47 个既有迁移部署成功、候选 schema diff 与手写 SQL 逐字一致、drift 检查退出码 0、Prisma Client 往返正确） | 未重新独立运行，基于对该沙箱脚本方法论的审阅（隔离度、不改动工作树、检查项覆盖面）判断可信，已在交付物要求里写明"真实 schema 变更上重做一遍"作为实施者的验证义务，不是我越过验证直接采信 |

## 未验证 / 未决项

- 三个角色（security、reliability、eval）仍未提交，HANDOFF.md v2 里已要求提交，但**提交动作本身发生在各自的会话里，不在我的控制范围内**——我无法代替它们提交，只能通过共享文件传达要求。
- `system.js:216` 非严格多用户模式读取：仅作为 explore agent 的副产品发现登记在 HANDOFF.md 第 3 节，**未复现、未确认是否真的构成问题**，不作为本轮结论的一部分。
- S0 的迁移安全性检查未由我本人独立重跑，依据见上表，如需更高置信度应在实施 PR 里重新产出该检查的证据。
- 未对 eval 的 mock selftest 报告（`reports/mock-selftest-20261130T015255Z/`）做内容核验（具体指标数值是否达标），已在 HANDOFF.md E1 任务单里要求 eval 角色自己核对并在交付报告中说明。

## 对其他角色的依赖

- 需要 security、reliability、eval 三个角色读取 HANDOFF.md v2 后实际执行"提交当前工作区"这一步，我无法替代。
- 需要用户对 P1 任务单里"是否授权推送以触发真实 GitHub Actions 运行"给出明确意见（我已裁定暂不授权，但这是可以被用户推翻的判断，不是技术上的硬限制）。

## 迁移 / 回滚影响

- 本次新授权了一项未来会发生的 schema 迁移（`20261129200000_mcp_credential_url_binding`，加一个可空列），但**本次我自己没有写入或应用任何迁移**，只是审批了 security 已经设计好并验证过的方案、分配了时间戳；实际迁移文件由 security 在实施 S0 时创建。回滚方式已在 HANDOFF.md S0 任务单引用的 security 报告附录 B.7 中给出（纯增量加列，回滚代码即可，列可保留）。

---

# 00-3 — 构建并验证集成候选（解决 schema.prisma+迁移的共享契约冲突）

task_id: 00（延续）
date: 2026-11-29
baseline: 63b1f80

## Ask

用户告知：platform 已给出唯一可认证的固定候选（`8db8961`，静态审核无缺陷，差一次真实 CI）；security 的 url-binding 已关闭上轮 9.3 高危项；reliability 补齐了高质量错误分类（还顺手修了 `genericOpenAi` 状态码一直被丢的真实 bug）；eval 有真实 mock 自测证据——三者代码都合格，但全部未提交且共同压在 `schema.prisma`+迁移两处共享契约上。

## 做了什么

1. **重新核实四个角色的实时状态**（这是一个真正并行运行的多会话环境，状态在我核查期间持续变化）：核查过程中亲眼确认 reliability（`911490c`）与 eval（`fc64b58`+`fbeb447`）在我两次检查之间**各自完成了真实提交**；platform 在此之前已追加 3 个新提交（`ef29fe2`、`8db8961`、`5a1b814`，含一次真实 GitHub Actions 运行的结果）；security 仍在工作区未提交。
2. **精确定位 schema.prisma 的"共同挤占"**：抽查 security（`serverUrlHash` 列，`user_mcp_credentials` 模型）与 reliability（`errorKind` 列，`document_index_jobs` 模型）两边的实际 diff，确认两处改动位于完全不同的 model、不同的行区间，文本层面不构成冲突；迁移时间戳也不冲突（`20261129120000` < `20261129190000`，security 实际使用的时间戳与我此前授权的 `20261129200000` 不同但同样晚于基线且不与 reliability 的冲突，予以接受，不要求其改名）。
3. **新建专用集成候选 worktree**：`codex-ckb-integrate-candidate`（分支 `integrate/candidate-1`，基于 `63b1f80`），依次 `git merge` reliability、platform、eval 三个角色的真实分支（全部干净合并，仅 `.gitignore` 因双方平行追加产生一次可预期的小冲突，手工解决），再把 security 当前工作区的 diff（`git diff` 只读导出）+ 3 个未跟踪新文件原样应用并单独提交一个节点（commit message 里明确标注"未经其本人提交，由 integrate 从工作区 diff 整合，不代表正式交付记录"）。
4. **在隔离的一次性容器里验证候选**（不使用共享的 `ckb-devbox`/`ckb-anythingllm` 等常驻容器，采用 security 报告附录 A 的方法：`DOCKER_CONTEXT=colima-ckb` 复用已在跑的 VM 的 Docker 引擎，但起一次性、断网、降权、只读复用 `node_modules` 命名卷的容器）：
   - Prisma：49 个迁移（47 基线 + security 的 `20261129120000` + reliability 的 `20261129190000`）部署到全新空库，全部成功；`prisma migrate diff` 对已应用迁移与当前 `schema.prisma` 做漂移检查，退出码 0，无差异。
   - jest：全量跑了一遍（`--maxWorkers=1`），首次因容器内存只给 2048m 导致一个 worker 被 OOM SIGKILL（`defaults.test.js` 所在的 worker），提高到 4096m 后稳定复现为 146/149 套件、2870/2876 项通过。
   - 对剩下 3 个失败套件（`mcpServers.test.js`、`instanceLease.test.js`、`effectiveModel.test.js`），**没有想当然地采信角色报告里"这是环境问题"的说法，而是独立用 `git archive 63b1f80`（纯净基线）在同样的容器配置下重新跑了一遍这 3 个套件做对照**：三者在基线上以相同方式失败（SQLite 相关用例、并发测试 5 秒超时、缺 `STORAGE_DIR`），证实与本次合并无关。

## 验证

| 项 | 命令 | 结果 |
|---|---|---|
| 候选分支合并是否干净 | `git merge codex/ckb-reliability`、`git merge codex/ckb-platform`、`git merge codex/ckb-eval` | 三次全部退出码 0，无冲突（除 `.gitignore` 一处已知的平行追加，手工解决） |
| security 工作区 diff 应用 | `git apply --check` 后 `git apply`（对已跟踪文件的 830 行 patch） | 退出码 0，无冲突 |
| schema.prisma 两处新增共存 | `grep -n "serverUrlHash\|errorKind" schema.prisma` | 46 行与 375 行分别命中，互不影响 |
| 49 个迁移部署到全新库 | 一次性容器内 `prisma migrate deploy --schema <临时 schema>` | "All migrations have been successfully applied." |
| 迁移与 schema 漂移检查 | `prisma migrate diff --from-migrations … --to-schema-datamodel … --exit-code` | 退出码 0，"No difference detected" |
| 全量 jest（4096m 容器，`--maxWorkers=1`） | `node node_modules/jest/bin/jest.js --maxWorkers=1` | 146/149 套件、2870/2876 项通过 |
| 3 个剩余失败套件是否为基线既有 | 同样 3 个套件在 `git archive 63b1f80`（纯净基线）的同一容器配置下单独重跑 | 三者同样失败，确认与本次合并无关 |
| 候选 SHA | `git log -1 --format=%H`（`integrate/candidate-1`） | `1e14e224f4df71e60772c810aa7faa2b34a8da96` |

## 未验证 / 未决项

- **security 仍未在自己的 worktree 提交**，候选分支里 security 的部分来自我对其工作区 diff 的只读整合（commit `150ace3`），不是其本人的提交 SHA；一旦其提交，需要核对内容是否一致，一致则用 `git cherry-pick` 替换为真实 SHA 以保证可追溯性，不一致则需要重新整合并重跑上述全部验证。
- **未跑应用栈级别的端到端测试**（`env/bin/e2e`）：本次验证止于 jest 单元/集成层与 Prisma 迁移层，S0（force-reload 修复）、E1（评测框架的 mock 自测）等需要真实应用栈才能走一遍的场景尚未在候选分支上验证——这些此前是各角色在自己的环境里分别验证过的（security 的 9.3/9.1 复现脚本、eval 的 mock selftest 报告），但没有在"四个角色合并之后的同一套代码"上重新跑一遍，存在"单独正确、合并后未知"的理论风险，虽然本次 jest 全量结果没有发现任何迹象支持这个风险，但没有排除它。
- platform 报告文件仍自称"R1"而非"P1"，纯文档标签问题，未代为修改（不是我的 worktree）。
- 我没有去推测"迁移总数 50"里那多出的 1 项是什么就直接认定为 `migration_lock.toml`（已用 `ls` 输出核实确实如此，仅在此注明推理依据，不算未验证项）。

## 对其他角色的依赖

- 需要 security 提交，以便把候选分支里的整合提交替换为其本人的真实提交。
- 是否现在就投入资源跑一次应用栈级别的端到端验证，还是等 security 提交之后再一起做，需要用户或我自己决定优先级（倾向于后者，避免对一个还会变的状态做重复验证）。

## 迁移 / 回滚影响

- 候选分支（`integrate/candidate-1`）上实际应用并验证了两个新迁移（security 的 `20261129120000_mcp_credential_url_binding`、reliability 的 `20261129190000_document_index_jobs_error_classification`），均为纯增量加列，无数据迁移、无破坏性变更；这是在一次性容器的临时数据库里验证的，没有对任何持久化存储（共享应用栈的 `ckb_app_storage` 卷）做任何操作。候选分支本身没有推送到任何远端，也没有合并进 `main` 或任何角色分支。
