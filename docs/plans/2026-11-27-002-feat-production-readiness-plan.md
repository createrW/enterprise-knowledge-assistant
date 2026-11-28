---
title: 企业知识助手生产就绪化 - Plan
type: feat
date: 2026-11-27
status: active
artifact_contract: spec-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: spec-plan-bootstrap
execution: code
deepened: 2026-11-27
---

# 企业知识助手生产就绪化 - Plan

## Goal Capsule

- **目标：** 这个知识助手可以交给一家企业做内部试运行，并且每一项保证都有证据：
  - 员工无论走网页、开发者 API 还是命令行，都只能看到本部门的文档，只能用本部门允许的模型，以本人身份调用工具；每一次工具调用在执行前就已留痕。
  - 检索与回答的质量第一次在真实模型上被测量，有可重复运行的评测和阈值。
  - 运维人员能看到索引积压、越权拒绝、模型失败，能备份恢复、能用 CI 在 Linux 上复现全部测试。
  - 企业可以用自己的身份系统登录，人员调岗、离职后的权限变化可控。
- **推荐做法：** 继续在固定版本的 AnythingLLM 上扩展，不重写。顺序是：
  1. 先按本轮审计的结果整改开发规范（86 条发现，P1 与 P2 全部修复，P3 逐条处理）。
  2. 再补齐生产四要素中不属于六步的部分：可观测、部署、安全基线。评测的缺口由第 3 步补上。
  3. 然后按用户给定的六步推进。
  新逻辑尽量放在本项目新增的文件里，上游文件只加挂载点，所有改动只进 `patches/all.patch`，冻结的补丁 0001 不动。
- **变化与不变：**
  - 不变：部门即工作区、检索前隔离、`/v1` 访问分级、官方 CLI 不改源码、单容器部署形态。
  - 新增约束：manager 角色不能再被分配；工具调用先记后执行；模型白名单覆盖 Agent 与不带模型参数的请求；API key 有到期、轮换、吊销状态；每条路由都必须声明访问方式，否则服务拒绝启动。
  - 新增能力：评测、指标与追踪、就绪检查、备份恢复、单实例保护、限流、OIDC 登录、混合检索、CI、英文 README。
- **权威顺序：** 用户本轮指令（先审计再整改、生产四要素、六步）> 本 Product Contract > 本 Planning Contract > 上一份计划 `docs/plans/2026-11-27-001-feat-enterprise-knowledge-assistant-mvp-plan.md` 与 ADR-0001 > 上游源码现状。
- **评审重点：** KTD3（异步错误兜底的进程策略）、KTD10（工具调用对所有工具一律先记后执行，记录写不进去就不执行）、KTD12（API key 软吊销与轮换）、KTD15（单实例租约与启动顺序）、KTD20（OIDC 只认 issuer 加 subject，同步不删除手工成员）。
- **验收重点：**
  - 审计确认的 3 条 P1 与 7 条 P2 各有回归测试。
  - 端到端测试在本地与 CI 上全部通过。
  - 故障注入证明“记录写不进去时工具不执行”“进程崩溃后进行中的调用被标记”“第二个实例拒绝接管”“备份可以恢复且凭证可解密”。
  - 真实模型评测报告给出检索召回、引用命中、拒答正确率，跨部门泄露为 0。
- **最大风险：** 改动面大，与上游的差异会继续增加；真实模型在 4 vCPU、约 3 GB 可用内存的虚拟机里能否跑完评测。前者由第 4 步的漂移检查与“新逻辑放新文件”的约束控制，后者先用 1.5B 量化模型，不够时降到 0.5B 并在报告中注明。
- **停止条件：**
  - 任何改动需要修改 `patches/0001-user-scoped-api-keys.patch` 时停下。
  - 向上游公开提交 PR 之前停下，请用户确认提交身份（KTD24）。
  - 发现某项改动会破坏已发布的 `/v1` 行为且无法做成向后兼容时停下并报告。
- **执行画像：** 单一代码仓库，所有安装、构建、测试都在 ckb 隔离环境内；实现单元按依赖分批执行，端到端测试只有一套应用栈，必须串行。
- **收尾归属：** 每个版本（v0.2.0、v0.3.0）各自完成文档、补丁导出、全量验证、多视角审查、收尾记录、打标签与推送；最终报告由本计划的执行方汇总。

---

## Product Contract

### Summary

这份计划把 MVP 推进到“可以内部试运行”：先修复本轮审计发现的规范缺口，补齐评测、可观测、部署、安全四个生产要素，再按用户给定的六步完成角色约束、文档对齐、许可证与 CI、真实模型评测、跟进上游、四项安全加固、企业登录、混合检索与英文 README。

### Problem Frame

**业务的难点在哪里。** 企业把内部文档交给大模型时，真正阻止上线的不是“能不能回答”，而是下面几件事：

| 业务痛点 | 现状 | 本计划的技术回应 | 怎样验证 |
|---|---|---|---|
| 部门之间的数据泄露（最核心） | 检索前隔离已有；但 manager 角色可越过隔离，单用户模式与继承入口不受新设计约束，任一员工可用畸形请求让进程退出 | 禁止 manager（R9）、读取安全配置失败时默认拒绝（R2）、启动时检查全站路由（R18）、异步错误兜底（R1） | 越权与畸形请求的回归测试；路由清单在启动与 CI 中双重检查 |
| 回答是否可信 | 引用能定位到页码与偏移，但从未在真实模型上测过检索和引用是否准确 | 评测框架与真实模型评测（R13–R15）；混合检索对中文的改进由评测决定（R23） | 评测报告：Recall@k、MRR、引用命中、拒答正确率 |
| 知识是否新鲜 | 更新与删除的一致性已做；入库有旁路、重复路径会产生重复文档、崩溃型任务可能无限重试 | 入库路径与一致性整改（R3） | 并发与故障注入测试 |
| 自动化动作的问责 | 工具调用记录在调用结束后才写，写失败照常执行；审批后不复核授权 | 先记后执行、状态机、崩溃对账（R19） | 写入失败注入时工具调用计数为 0；崩溃后记录被标记 |
| 模型与成本治理 | 白名单只校验显式选择；Agent、默认模型、嵌入组件可绕过 | 白名单覆盖全部对话路径（R20） | 每条路径的越界请求都被拒绝 |
| 身份的生命周期 | 只有本地账号；API key 不会过期，吊销是硬删除 | key 到期、轮换、软吊销（R21）；OIDC 登录与部门映射（R22） | key 生命周期与 OIDC 的端到端测试 |
| 可运维 | 只有一个不查任何依赖的 `/api/ping`；没有备份脚本；停止信号到不了进程；第二个实例会破坏第一个实例的任务 | 指标、追踪、就绪检查、值班手册（R5）；备份恢复、单实例租约、优雅停止（R6） | 恢复演练、租约冲突测试、就绪检查测试 |
| 中文检索质量 | 只有向量检索；演示用的是不带语义的哈希向量 | 真实多语言嵌入模型评测（R14）；n-gram 全文检索加向量的混合模式（R23） | 同一评测集上的向量与混合两组指标 |

**本轮审计的结论。** 对 7 个子系统做了规范审计（并发与竞态、防御性编程、错误处理与可恢复性、资源与超时、日志与敏感信息），共 86 条发现，每条都由独立的质疑者复核，没有一条被推翻。复核后 P1 有 3 条（其中两条是同一个问题：`/v1` 的异步中间件对畸形请求体没有兜底，任一员工一个请求就能让进程退出；另一条是 automatic 模式下员工选的模型被静默忽略），P2 有 7 条，其余为 P3。五条规范在各子系统中基本都是“部分遵循”。逐条处置见附录 A。

**生产四要素的现状。**

| 要素 | 现状 | 缺口 | 由谁补上 |
|---|---|---|---|
| 评测（eval） | 只有 mock 模型；检索与回答质量没有任何证据 | 评测集、指标、阈值、真实模型运行 | 第 3 步（U21、U22），混合检索的对比在 U31 |
| 可观测（trace） | winston 彩色文本日志；没有请求 ID、指标、追踪；`/api/ping` 恒为 200 | 关联 ID、结构化日志、指标、追踪、就绪检查、值班手册 | U9、U10、U15 |
| 部署（deploy） | 只在 macOS 加 Colima 上验证；镜像标签浮动；没有备份脚本；入口脚本不转发停止信号；没有单实例保护 | Linux 与 CI、镜像固定、备份恢复、优雅停止、单实例租约、生产部署说明 | U11、U12、U15，以及第 2 步（U19、U20） |
| 安全（security） | 核心的隔离与绑定已做；登录无限流、跨域反射任意来源、凭证加密无完整性校验、密钥缺失时静默生成 | 限流、跨域收紧、认证加密、密钥启动校验、访问审计；第 5 步的四项加固；第 6 步的企业登录 | U13、U14，以及第 1、5、6 步 |

### Actors

- A1. 员工：通过网页、开发者 API 或官方命令行提问、检索、调用工具。
- A2. 管理员：管理部门、成员、模型白名单、工具授权、API key；查看调用记录与审计事件。
- A3. 运维人员：部署、升级、备份恢复、根据告警处理故障。
- A4. 评审者与 CI：在 Linux 上复现测试、评测与补丁检查。
- A5. 企业身份提供方（IdP）：负责员工的登录与用户组。

### Requirements

**规范整改（审计）**

- R1. 任何员工发出的畸形请求（错误的内容类型、无法解析的请求体）只得到 4xx，进程不会退出；路由中抛出的异常由统一的错误处理返回 5xx；进程级的未处理异常有记录和计数。
- R2. 读取多用户模式等安全相关配置失败时默认拒绝（503），不回落为单用户的放行语义。
- R3. 审计复核后的 P1 与 P2 全部修复，各有回归测试；P3 逐条“修复”或“说明后不做”，不做的写入实施范围边界或残余风险，见附录 A。

**生产四要素：可观测**

- R4. 每个请求有关联 ID：出现在响应头、结构化日志、调用记录与追踪中，网页、`/v1`、命令行、Agent 会话一致。
- R5. 提供指标（索引队列、越权拒绝、登录与 key 校验失败、模型调用的延迟与错误与用量、工具调用状态、实例租约、就绪状态）、可选的 OpenTelemetry 追踪（检索、模型调用、工具调用、索引任务）、反映数据库与向量库与索引 worker 与租约状态的就绪检查，以及按告警组织的值班手册。

**生产四要素：部署**

- R6. 提供停机一致性的备份与恢复脚本（数据与密钥分开保存、恢复前比对密钥指纹、恢复后自动校验），有恢复演练测试；有待执行的数据库迁移时，启动前自动快照数据库。
- R7. 同一份数据只允许一个实例运行：第二个实例拒绝启动并说明持有者；收到停止信号时停止接收请求、结束当前任务、释放租约后退出；本项目自有的镜像按摘要固定；编排补齐重启策略、资源上限、安全选项与基于就绪检查的依赖。

**生产四要素：安全**

- R8. 生产模式下缺少或使用占位符的 `JWT_SECRET`、`SIG_KEY`、`SIG_SALT` 会让服务拒绝启动；登录、口令恢复、邀请接受与 API key 校验按失败次数限流；跨域只允许配置的来源（嵌入组件沿用其自身的来源白名单）；工具凭证改用带完整性校验的加密并迁移已有数据；文档内容查看与原件下载留下审计事件；`/v1` 管理操作的审计事件带操作者。

**第 1 步**

- R9. 任何入口（网页管理、`/v1` 管理）都不能把用户设为 manager；库中已有的 manager 按普通员工对待，启动时列出这些账号。
- R10. README 的五处说法与实现一致，“已知限制”补全（原件与页码只支持 PDF 与 TXT、单用户模式不受新权限设计约束、继承入口的边界等）。

**第 2 步**

- R11. 本项目自有的代码以 MIT 许可发布，上游的 MIT 声明保留。
- R12. 每次推送都在 Linux CI 上自动运行 lint、单元测试、补丁检查、评测框架的 mock 运行与端到端测试，失败时保留日志；README 显示 CI 状态。

**第 3 步**

- R13. 有一套可重复运行的评测：中文评测集覆盖两个部门，包括有标准出处的问题、应当拒答的问题、跨部门诱导问题；指标包括 Recall@k、MRR、引用命中率、关键事实覆盖率、拒答正确率、跨部门泄露数。
- R14. 评测在真实的多语言嵌入模型与本地小模型上运行，模型全部在隔离环境内运行，文档不出境；报告记录模型名称、文件哈希、硬件、耗时与全部指标。
- R15. 评测有阈值：跨部门泄露必须为 0；其余指标不得低于基线减去容差；质量未达标与基础设施失败用不同的退出码区分。

**第 4 步**

- R16. 补丁 0001 的英文 PR 说明与可直接提交的分支准备就绪；向上游公开提交需要用户确认提交身份后进行。
- R17. 跟进上游有书面流程与脚本：检测上游新版本，尝试应用全量补丁并报告冲突；CI 每周运行一次漂移检查。

**第 5 步**

- R18. 服务启动时检查每一条路由（网页、`/v1`、嵌入组件、浏览器扩展、移动端、WebSocket、静态资源）都使用了已知的鉴权方式或列入带理由的公开名单；生产模式下有遗漏则拒绝启动并列出遗漏；同一检查在 CI 中运行。
- R19. 每次 MCP 工具调用在任何对外请求之前先写入调用记录，记录写不进去时不执行；状态按状态机条件更新；审批通过后、发送前复核授权与凭证；进程崩溃留下的未完成记录在启动时被标记为“已中断”或“结果未知”。
- R20. 所有对话路径都受部门模型白名单约束：网页、`/v1`、线程、OpenAI 兼容接口、Agent、嵌入组件的模型覆盖；不带模型参数时校验工作区默认模型；员工显式选择的模型在 Agent 路径上同样生效或被拒绝，不再被静默忽略。
- R21. API key 有到期时间（新 key 默认有到期，存量 key 不回填）；过期或已吊销的 key 返回 401 与机器可读的原因；员工可以在网页轮换自己的 key（旧 key 在宽限期后失效，也可立即作废）；网页与 `/v1` 都能查看当前 key 的到期时间；管理员可以通过网页与 `/v1` 列出和吊销 key。

**第 6 步**

- R22. 支持通用 OIDC 登录（默认关闭）：首次登录自动建号；按 IdP 用户组映射部门成员关系并在每次登录时同步；管理员组映射为管理员，不会映射出 manager；本地口令登录保留给本地管理员作为应急。
- R23. 检索支持按工作区开启的“全文加向量”混合模式，中文可用，同样遵守部门隔离与“只认活动文档”；是否在演示环境默认开启由评测结果决定。
- R24. 有英文 README，与中文 README 互相链接，结构一致。

### Acceptance Examples

- AE1. **Covers R1.** 员工用自己的 key 向 `POST /api/v1/openai/chat/completions` 发送 `Content-Type: text/plain`、正文为 `x` 的请求，得到 400；随后的正常请求照常成功，进程没有重启。
- AE2. **Covers R19.** 让调用记录的写入失败（故障注入），员工在网页请求一个只读工具与一个写工具：两者都不执行，mock MCP 的调用计数为 0，员工看到“审计不可用，未执行”。
- AE3. **Covers R19.** 写工具已获批准、请求已发给 MCP 服务时杀掉进程；重启后这条记录为“结果未知”，不会被自动重试。
- AE4. **Covers R21.** 员工的 key 已过期：`/v1` 与命令行都得到 401，原因为 `api_key_expired`；员工在网页轮换后，新 key 立即可用，旧 key 在宽限期内仍可用、宽限期后得到 401；同时点两次轮换只产生一把新 key。
- AE5. **Covers R20.** 管理员把系统默认模型改到白名单之外后，员工不带模型参数的提问得到 403 与允许列表；员工在 automatic 模式下选了允许的模型并触发 Agent，Agent 使用该模型。
- AE6. **Covers R18.** 新增一条没有任何鉴权中间件、也不在公开名单里的路由：生产模式启动时进程以专用退出码退出，日志列出这条路由；CI 中同一检查失败。
- AE7. **Covers R7.** 第一个实例运行中，用同一份数据再启动一个实例：第二个实例等待一个租约周期后退出，日志给出持有者的实例 ID 与最后心跳时间；第一个实例不受影响。
- AE8. **Covers R6.** 备份后删除存储卷并恢复：文档、聊天、调用记录都在，工具凭证可解密；用错误的密钥恢复时，恢复脚本在启动前报告密钥指纹不一致并停止。
- AE9. **Covers R22.** IdP 用户属于“研发”组：首次登录后成为研发部门成员；把他移出“研发”组并重新登录后，他不再能访问研发部门，管理员手工加给他的其他部门成员关系保留。
- AE10. **Covers R9.** 管理员通过网页或 `/v1` 把用户角色设为 manager，得到 400；库中已有的 manager 账号只能看到自己所属的部门。

### Success Criteria

- 审计复核后的 P1 与 P2 全部关闭并有回归测试；附录 A 中每一条 P3 都有处置。
- jest、端到端测试、重启恢复测试、恢复演练、评测框架的 mock 运行在本地与 CI 上全部通过。
- 真实模型评测跑完一次，跨部门泄露为 0，报告入库。
- 补丁 0001 的内容与哈希保持不变，`patches/all.patch` 能在纯净上游上应用并与工作树一致。
- v0.2.0 与 v0.3.0 打标签并推送，README 的每个数字都能在仓库里找到出处。

### Scope Boundaries

- 同一部门内的文档级权限、一份文档对多个部门共享。
- 多实例横向扩展、外部队列、PostgreSQL；本计划只保证单实例下的正确性，并用租约阻止误起第二个实例。
- SCIM、IdP 的后端注销通知、定时的成员关系同步；离职后的即时断权依赖管理员停用账号。
- 移动端界面适配、除中文与英文以外的界面翻译。
- Telegram、社区 Hub 等继承入口的功能改造；它们只纳入路由清单与威胁模型。
- 调用记录导出、用 key 吊销自身、`/v1` 上的工具凭证状态查询（入口对等性分析中列为后续）。
- 云端模型服务；评测只用隔离环境内的本地模型，避免文档出境。

#### Deferred to Follow-Up Work

- 上游 PR 的公开提交：材料在 U23 准备好，提交需要用户确认身份。
- 继承入口（浏览器扩展、聊天附件）改为走索引任务表：响应形状会变，浏览器扩展前端的依赖未核实。
- 检索规模优化（附录 A 中 indexing-10、indexing-11）：在聊天行数或文档体积达到触发条件时再做。

### Dependencies

- 固定的上游 AnythingLLM `b01447009150507ae0cfd1304e3492fcaf2a92d8` 与官方 CLI `00fcd8592c47e6ee56c71c8afdfb92aad56f7a11`。
- 新的 npm 依赖（版本已在 npm 官方源核实，见 Evidence & Limitations）：`prom-client`、`express-rate-limit`、OpenTelemetry 2.x 一组、`openid-client`、`jose`（仅 mock 身份提供方）。
- 新的镜像：llama.cpp 服务端（评测）、Jaeger（可选的追踪演示），均已核实支持 arm64 与 amd64。
- 模型文件：`Qwen/Qwen2.5-1.5B-Instruct-GGUF` 的 Q4_K_M（Apache-2.0）、AnythingLLM 原生嵌入引擎内置的 `MintplexLabs/multilingual-e5-small`。
- GitHub Actions（私有仓库，按分钟计费的免费额度内）。

### Sources

- 规范审计的卷宗与复核结论：附录 A 汇总；原始卷宗在本次运行的暂存目录，不入库。
- 上一份计划：`docs/plans/2026-11-27-001-feat-enterprise-knowledge-assistant-mvp-plan.md`。
- 底座选型：`docs/architecture/adr-0001-base-selection.md`。
- 对照 12 个同类项目的结论：`.research/_pov/oss-compare-2026-11-27/`（不入库）。
- 设计文档：`docs/architecture/architecture.md`、`docs/architecture/consistency-policy.md`、`docs/architecture/threat-model.md`、`docs/testing.md`、`docs/startup.md`。

---

## Planning Contract

### Key Technical Decisions

**顺序与边界**

- KTD1. **执行顺序与版本。** 先把已验证的 v0.1.1 合入 `main` 并打标签；随后在新分支上按“规范整改 → 生产四要素中不属于六步的部分 → 第 1 至 5 步”完成 v0.2.0，再完成第 6 步作为 v0.3.0。理由：用户要求先审计、先合规，再走六步；把企业登录与混合检索放进 v0.3.0，是因为混合检索是否默认开启要等第 3 步的评测结果，而企业登录改动面最大，单独成版便于回滚与验收。
- KTD2. **补丁与上游差异。** 冻结的 `patches/0001-user-scoped-api-keys.patch` 内容与哈希不变；所有新改动只进 `patches/all.patch`（`scripts/export-patches.sh all`），不另开 0002，因为命名导出不是相对 0001 的增量，两个补丁会在重叠文件上冲突。新逻辑放进本项目新增的文件（主要在 `upstream/anything-llm/server/utils/observability/`、`upstream/anything-llm/server/utils/security/`、`upstream/anything-llm/server/utils/boot/` 下），上游文件只加挂载行与必要的调用点。代价是 all.patch 继续变大；由第 4 步的漂移检查发现与上游的冲突。

**规范整改**

- KTD3. **异步错误兜底与进程策略。** `apiAccess.js` 里所有异步中间件内部捕获异常：请求体无法解析返回 400，其余返回 500；新增一个项目自有的异步路由包装函数，供其他异步中间件与处理函数使用；在全部路由之后挂统一的错误处理中间件，返回不含堆栈的 JSON 与请求关联 ID。进程级：`unhandledRejection` 记录日志与计数，不退出（来源是请求内的异步代码，进程状态没有被破坏）；`uncaughtException` 记录后走快速停止（不等待索引尝试结束，最多 5 秒用于释放租约与冲刷日志）并以非零码退出，由编排的重启策略拉起，因为此时进程状态已不可信。上游路由中没有包装的异步处理函数发生拒绝时，请求会一直挂起直到客户端超时，这是上游既有行为，记入残余风险，由计数指标暴露。被拒绝的方案：引入 `express-async-errors` 一类的猴子补丁依赖，隐式且难以测试。
- KTD4. **安全相关的读取失败默认拒绝。** 新增一个“读取多用户模式，失败即抛错”的项目自有读取函数，所有据此做鉴权判断的入口都改用它：`validApiKey`、`validatedRequest`、`flexUserRoleValid`、`strictMultiUserRoleValid`、Agent 的握手校验、浏览器扩展与移动端的令牌校验。读取失败一律返回 503，不再回落为单用户语义。其余“读取失败被当成不存在”的上游写法只在影响权限判断的路径上修改，其余记为后续（附录 A 的 models-12）。

**可观测**

- KTD5. **请求上下文与关联 ID。** 用 `AsyncLocalStorage` 保存请求上下文（关联 ID、追踪 ID、用户 ID、入口、key 前缀），沿用 `server/utils/MCP/identity.js` 已有的做法。关联 ID 中间件挂在 `server/index.js` 最前面（跨域中间件之前）：服务端始终生成自己的 UUID 作为关联 ID，写入响应头、日志、调用记录与审计事件；入站的 `X-Request-Id` 符合安全格式（8 到 128 个字母、数字、点、下划线或连字符）时只作为 `client_request_id` 记入日志，不进入审计记录，避免客户端伪造关联关系。Agent 的 WebSocket 每个连接生成一个关联 ID，该连接里的工具调用沿用它。调用记录表与审计事件写入关联 ID。官方 CLI 不发送关联 ID，由服务端生成并在响应头返回。
- KTD6. **指标。** 用 `prom-client` 15.1.3，在独立的内部端口（`METRICS_PORT`，默认 9464）上提供，不向宿主机发布，可选 `METRICS_TOKEN` 作为 Bearer 校验。指标目录见附录 B，标签只用路由模板、有限枚举值与配置内的模型名，不出现用户标识与内容。被拒绝的方案：挂在主端口（要与 SPA 兜底路由和鉴权纠缠）；OpenTelemetry 指标 SDK（依赖更多，拉取方式不如 Prometheus 通用）。
- KTD7. **追踪。** 用 OpenTelemetry JS 的 2.x 一组（`@opentelemetry/api` 1.9.x、`sdk-trace-node` 与 `sdk-trace-base` 2.12.1、`exporter-trace-otlp-http` 0.223.2 及其配套包），精确锁定版本，安装后用 `npm ls` 确认没有 peer 依赖冲突。只有设置了 `OTEL_EXPORTER_OTLP_ENDPOINT` 才初始化，否则走 API 的空实现，没有开销。只做手工埋点：HTTP 请求根 span、检索、模型调用、工具调用、索引任务。接受入站 W3C `traceparent`。停止时冲刷。理由：2.x 的 `sdk-trace-node` 是 Node 侧成熟路径；3.x 的 `@opentelemetry/sdk-trace` 刚发布，与 2.x 包要求的 API 版本互斥，不能混用。不做自动插桩，避免对 express、prisma、openai 的加载顺序产生约束。
- KTD8. **就绪检查。** 新增公开的 `GET /api/ready`，只返回布尔结果：数据库可查询、向量库可连接、索引 worker 的心跳在 3 个轮询周期内、本实例持有租约、启动任务已完成。全部满足返回 200，否则 503。worker 心跳由独立的定时器每个轮询周期更新，只表示 worker 循环仍然存活，与单次索引尝试的时长无关，长时间的入库不会让就绪检查失败。就绪检查由可注册的探针组成：U10 注册数据库、向量库与 worker 心跳，U11 注册租约与启动任务。`/api/ping` 保持为存活检查。编排的健康检查改用就绪检查。
- KTD9. **结构化日志。** 修改上游的 winston 日志模块：`LOG_FORMAT=json`（生产编排中默认）时输出 JSON 行，字段包括时间、级别、服务、消息、关联 ID、追踪 ID；否则保持上游的彩色文本。新增的环境变量通过编排的 `environment` 传入，因为 `env/app.env` 会被上游的 `dumpENV` 按白名单回写，只写在那里的键会丢失。

**第 5 步的四项加固**

- KTD10. **工具调用先记后执行，对所有工具一律如此。** 在 `runMcpToolCall` 发出任何对外请求之前写入一条状态为“已开始”的记录（含关联 ID、完整参数的 SHA-256、脱敏后的参数）；写入失败或超过 5 秒，不执行，返回“审计不可用”。状态迁移一律用条件更新（只有处于预期状态时才更新）。审批通过后、发送前，重新校验授权与凭证；不通过记为 `denied`（不是 `approval_rejected`）并保留“已批准”标记。MCP 工具的审批卡不再允许编辑参数，保证批准的就是发出的。进程崩溃留下的记录在启动时（取得租约之后、开始监听之前）统一处理：未执行的标为“已中断”，已发出的标为“结果未知”，不自动重试。状态机见下方图示。被拒绝的方案：只读工具写记录失败时放行。理由是读取同样以员工凭证访问外部数据，问责要求一致；数据库写不进去时聊天记录本身也写不进去，额外损失的可用性很小。
- KTD11. **模型白名单的统一校验点。** 所有路径都调用 `server/utils/helpers/modelSelection.js` 里的同一个校验：
  1. 显式选择的模型，沿用现有校验。
  2. 不带模型参数时，校验工作区实际生效的默认模型（工作区设置或系统默认）；不在名单内返回 403 与允许列表。
  3. Agent：本次请求有已通过校验的显式选择时，Agent 使用该模型；否则校验 Agent 实际解析出的模型，不在名单内拒绝启动并说明原因。网页 Agent 与 `/v1` 的临时 Agent 走同一个函数。
  4. 嵌入组件的模型覆盖同样校验。
  5. 保存工作区设置时同时校验对话模型与 Agent 模型。
  单用户模式的定时任务没有工作区，不在范围内。
- KTD12. **API key 的到期、软吊销与轮换。**
  - 新增可空列 `expiresAt`、`revokedAt`、`replacedById`。
  - 策略由环境变量控制：新 key 默认 90 天（`API_KEY_DEFAULT_TTL_DAYS`），最长 365 天（`API_KEY_MAX_TTL_DAYS`），轮换宽限 24 小时（`API_KEY_ROTATION_GRACE_MINUTES`，默认 1440，端到端测试可设为 0）。不过期的 key 只有在 `API_KEY_ALLOW_NO_EXPIRY=true` 时才允许管理员创建。存量 key 保持不过期，不回填，界面标为“不过期（旧 key）”。
  - 校验顺序：未知 key 仍返回 403；已吊销返回 401 `api_key_revoked`；已过期返回 401 `api_key_expired`；之后才是已有的用户检查。判定只在 `validApiKey` 一处，使用服务端时间；已经通过校验的请求不会被中途掐断。
  - 吊销改为软吊销，保留记录以便审计与区分“已吊销”和“从未存在”。已吊销与已过期的记录按保留期清理。
  - 轮换只能用网页会话，不能用 key 本身，否则窃取者可以无限续期。轮换在事务里用条件更新完成，并发的第二次请求返回 409；可选“立即作废旧 key”。
  - `GET /v1/auth/key` 返回当前 key 的前缀、名称、到期时间与最近使用时间；管理员可以在 `/v1` 列出与吊销 key，但代发 key 仍只在网页，避免明文出现在脚本里。
  被拒绝的方案：给存量 key 统一回填到期时间（所有 CLI 会在同一天同时失效）。
- KTD13. **启动时的全站路由清单。** 在本项目自有模块里维护“已知鉴权中间件”集合（`validatedRequest`、`validApiKey` 与各访问级别、`validBrowserExtensionApiKey`、移动端的设备令牌与注册令牌校验、嵌入组件的配置校验），并维护一份带理由的公开名单（方法加完整路径，并说明实际鉴权发生在哪里，例如 Agent WebSocket 在握手时校验）。全部路由注册完成后、开始监听之前，遍历 Express 的路由栈：带已知鉴权中间件的视为已声明，其余必须在公开名单里。生产模式下有遗漏则一次性列出并以退出码 78 退出；开发模式只告警。`/v1` 清单测试中的公开豁免并入同一份名单，原有的“每条 `/v1` 路由恰好一个访问级别”测试保留。被拒绝的方案：给约 340 条上游路由逐条打标记，差异暴涨。
- KTD14. **manager 角色。** 在唯一的校验点 `server/models/user.js` 的角色校验里，`CKB_FORBID_MANAGER_ROLE`（默认开启）时拒绝 manager，网页与 `/v1` 的管理接口因此返回 400。库中已有的 manager 在用户载入的唯一收口按 default 对待：`User.get` 与 `User.where` 返回的对象角色为 default，原始角色另存为只读字段 `rawRole`，只用于管理员的用户列表与启动时列出这些账号。这样浏览器扩展、移动端令牌、MCP 授权复核、Agent 运行期等所有按 `User.get` 载入用户的路径都自动生效，不必逐处修改。前端的角色下拉去掉 manager。被拒绝的方案：用数据迁移把 manager 改成 default（不可逆，会出乎管理员意料）；只改前端（可以绕过）。

**部署**

- KTD15. **启动顺序、单实例租约与优雅停止。**
  - 启动任务从两份重复的 `listen` 回调中抽出（HTTPS 路径的 `bootSSL` 调用也移到全部路由注册之后，与 HTTP 路径一致），改为在监听之前按顺序执行：密钥校验、路由清单检查、取得租约、旧 key 升级、凭证加密迁移、工具调用对账、启动索引 worker；之后才开始监听，就绪检查转为通过。旧 key 升级失败时重试 3 次，仍失败则以非零码退出，不再静默放行。
  - 租约存放在新表 `instance_leases`：TTL 60 秒，每 20 秒续约一次，续约用“持有者等于自己”的条件更新。第二个实例最多等待 TTL 加 10 秒，仍被占用则以退出码 75 退出，并输出持有者的实例 ID、启动时间与最后心跳。续约时条件更新返回 0 即视为失去租约：停止接收请求、停止 worker、退出，避免两个实例同时写；续约抛出异常（例如数据库忙）则在剩余 TTL 内重试，距离到期不足一个续约周期时才视为失去租约。持有者 ID 每次启动随机生成。只使用应用所在主机的时钟；共享网络文件系统上的部署明确不支持。
  - 收到 SIGTERM 或 SIGINT：就绪检查转为不通过，停止接收新连接，等待当前索引尝试结束（最多 `SHUTDOWN_GRACE_MS`，默认 30 秒，超时则交给下次启动的重新入队），冲刷追踪，释放租约，退出。
  - 用项目自有的入口脚本 `env/app/entrypoint.sh` 覆盖上游入口（编排的 `entrypoint`）：执行迁移（迁移前快照见 KTD16），启动 collector 与 server，捕获并转发停止信号；保持上游 `wait -n` 的语义：任一子进程退出，就向另一个转发 TERM、等待其结束，并以先退出者的退出码退出，collector 崩溃同样会让容器退出并被重启策略拉起；编排加 `init: true` 与 `stop_grace_period`。不修改上游的 `docker/docker-entrypoint.sh` 与 Dockerfile。
  - 编排加固：重启策略、内存上限、`no-new-privileges`、对 mock 服务 `cap_drop: ALL`、基于健康检查的依赖、uid 由 `CKB_UID` 决定；本项目自有的 Dockerfile 与编排里的第三方镜像按摘要固定。上游 Dockerfile 的基础镜像不改，在部署说明中注明。
- KTD16. **备份与恢复。** 采用停机一致性快照：备份时停止应用容器，打包数据库、LanceDB、`documents`、`originals`、`comkey`、`plugins`、`assets`（模型文件与向量缓存可重建，不进备份），写入校验清单（文件哈希、最新迁移名、镜像摘要、嵌入引擎与模型、密钥指纹），先写临时目录再原子改名并写完成标记。密钥默认不进备份包，清单只记录指纹；恢复前比对指纹，不一致则停止，除非显式确认接受“凭证将无法解密”。恢复后自动校验：完整性检查、向量记录与 LanceDB 行数、活动文档都有向量、凭证可解密的数量、就绪检查。项目入口脚本在有待执行迁移时先用 SQLite 的 `VACUUM INTO` 生成一份数据库快照（即使有其他进程误连同一个库，结果也是一致的），保留最近 5 份。备份包、清单与快照以 umask 077 创建、目录权限 700；备份包含全部部门的明文数据，部署说明要求离机存放前加密。被拒绝的方案：运行中复制 LanceDB 目录（可能得到不一致的清单与数据文件组合）；为在线备份新增管理端点（增加上游改动与攻击面）。

**安全**

- KTD17. **限流。** `express-rate-limit` 8.7.5（提供 CommonJS 导出）作为直接依赖，计数存在内存里（单实例由租约保证；重启会清空计数，在文档中写明）。按业务结果计数，而不是按状态码：多用户模式下登录失败返回的是 HTTP 200。登录按“来源 IP 加用户名”每 15 分钟 10 次失败、按来源 IP 每 15 分钟 50 次失败；口令恢复、重置与邀请接受按来源 IP 每 15 分钟 10 次；OIDC 登录发起与回调各按来源 IP 每 15 分钟 30 次；`/v1` 只对“未知 key”（403）计数，每 5 分钟 30 次，不计已过期、已吊销与停用，避免一个用着过期 key 的脚本把整个出口地址锁住。超限返回 429、`Retry-After` 与和原有 `valid:false` 兼容的 JSON。不做按账号的硬锁定，防止攻击者把管理员锁在门外。来源地址只信任 `TRUST_PROXY` 指定的代理跳数（默认 0）。生产模式下 `TRUST_PROXY` 为 0 却在请求中看到 `X-Forwarded-For` 时，写一次错误级别日志并把指标 `ckb_proxy_misconfig` 置 1，因为这时所有用户共用代理地址，一个来源的失败会让全员被限流；随计划提供的反向代理示例显式设置 `TRUST_PROXY=1`，值班手册把“全员 429”列为这一错配的症状。端到端测试栈设置 `TRUST_PROXY=1`，限流用例为每个场景使用专用的 `X-Forwarded-For` 地址与一次性用户名，不占用 devbox 的真实出口地址。
- KTD18. **跨域。** 新增 `CORS_ALLOWED_ORIGINS`；未设置时 `/api` 不再返回跨域头（同源的前端不受影响）。嵌入组件沿用其自身的来源白名单，浏览器扩展的路由保持原样（Bearer key 鉴权），开发模式保持原样以便 Vite 开发服务器。会话凭证放在 `Authorization` 头里而不是 cookie，所以原来的反射式跨域并不能造成跨站请求伪造；这一项是纵深防御，在文档中如实说明。
- KTD19. **工具凭证的认证加密。** 新增项目自有的加解密模块：新格式为 `v2:` 前缀加 AES-256-GCM（随机 12 字节 IV、16 字节认证标签），密钥由现有的 `SIG_KEY`、`SIG_SALT` 经 scrypt 派生，不引入新密钥。旧格式（上游 `EncryptionManager` 的 AES-256-CBC）只用于读取，启动时在事务里把旧记录重新加密为新格式，可重复执行。解密失败的记录状态为“无法解密”，界面提示重新填写，绝不把解密结果不可信的值发给 MCP 服务。旧格式没有认证标签，用错误密钥解密时偶尔会“成功”得到乱码，所以旧格式的解密结果必须通过凭证格式校验（只允许可见 ASCII、无空白与控制字符），不通过的记为“无法解密”且不重新加密。被拒绝的方案：修改上游 `EncryptionManager`（上游其他数据也用它，影响面大）。
- KTD20. **企业登录（OIDC）。**
  - 用 `openid-client` 6.9.1（纯 ESM，CommonJS 的服务端用动态 `import()` 加载），授权码流程加 PKCE（S256）、state、nonce；ID token 的签名、iss、aud、exp 由库校验，时钟偏差容忍 60 秒。
  - 身份只按 (issuer, subject) 绑定，存放在新表 `user_identities`，唯一约束防止并发首次登录建出两个账号；不按用户名或邮箱关联已有账号，防止在 IdP 里改名后接管本地管理员。
  - 首次登录自动建号：用户名由 `preferred_username` 或邮箱规范化得到，冲突时加后缀；口令填不可用的随机哈希，这类账号不能走本地口令登录与恢复码流程。
  - 部门成员关系：`workspace_users` 新增可空的 `source` 列；每次登录按 `OIDC_GROUP_WORKSPACE_MAP`（用户组到部门的映射）计算目标集合，只增删来源为 OIDC 的行，管理员手工添加的成员关系不动；映射到不存在的部门只告警。
  - 角色：在 `OIDC_ADMIN_GROUPS` 里为管理员，否则为普通员工，每次登录重算；永远不会映射出 manager。本地管理员不受影响，作为 IdP 故障时的应急入口。
  - 会话：回调成功后签发一次性的临时令牌（沿用现有的临时令牌机制），前端用它换取会话 JWT，会话 JWT 不出现在 URL 里。换取会话的端点自己签发 JWT，有效期取 `OIDC_SESSION_TTL_HOURS`（默认 12 小时），不沿用 `JWT_EXPIRY`。
  - 登录状态：state、nonce 与 PKCE 校验码存在内存里，带 10 分钟过期与容量上限（单实例）；容量满时拒绝新的登录发起并返回 503，不淘汰已有的 state。发起登录时同时下发一个短期、HttpOnly、SameSite=Lax 的随机绑定 cookie，其哈希与 state 一起保存；回调时 cookie 与 state 记录必须匹配，防止登录 CSRF。这是 OIDC 流程中唯一使用的 cookie。
  - 配置：`OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET`、`OIDC_REDIRECT_URI`（显式配置的绝对地址，不从请求头推断）、`OIDC_GROUPS_CLAIM`（默认 `groups`，从 ID token 读取）、`OIDC_GROUP_WORKSPACE_MAP`、`OIDC_ADMIN_GROUPS`、`OIDC_ALLOWED_GROUPS`（可选；设置后只有这些组的用户能登录，未设置时所有能在 IdP 登录的用户都能建立一个没有部门的账号）。
  - 离职与禁用：本系统收不到 IdP 的通知，已发出的会话与该用户的 API key 在下次登录同步前仍有效；即时断权靠管理员停用账号（停用会让所有会话与 key 在下一次请求时失效），写入值班手册。
  - 默认关闭（`OIDC_ENABLED=false`）。测试用的身份提供方是项目自有的 mock 服务，用 `jose` 签发令牌，支持故障注入（错误签名、错误 aud、过期、nonce 不匹配、缺少用户组）。

**评测与检索**

- KTD21. **评测设计。**
  - 语料与题目：合成的中文语料，两个部门各约 20 份文档，每份文档标题唯一并含唯一暗号；检索题每部门约 60 道，带标准出处（文档与页码）；回答题每部门约 20 道，带关键事实；另有应当拒答的问题、跨部门诱导问题与文档内的提示注入样例。数据集放在 `eval/datasets/`，带版本号。
  - 判定口径：给 `/v1/workspace/:slug/vector-search` 的响应增加 `docId`、`page`、`chunkStart`、`chunkEnd` 字段（只增不改），检索命中按 docId 判定；回答题走 `/v1` 的对话接口，按引用的 docId 判定引用命中，按关键事实的出现判定覆盖，按暗号判定跨部门泄露。检索时显式固定 topN 与阈值。
  - 运行环境：评测在独立的存储卷上运行，与演示数据隔离（换嵌入模型会清空全部文档登记，且向量维度不同）；评测前先确认所有入库任务成功、文档数符合预期，否则判为基础设施失败。
  - 真实模型：对话模型用 llama.cpp 服务端加 Qwen2.5-1.5B-Instruct 的 Q4_K_M 量化文件，经现有的 generic-openai 端点配置接入，顺带验证“换真实端点只需改配置”这一说法；嵌入用 AnythingLLM 原生引擎内置的 `MintplexLabs/multilingual-e5-small`（原生引擎中唯一声明支持中文的模型）。模型文件下载时校验哈希。温度固定为 0。
  - 阈值：跨部门泄露必须为 0；其余指标以首次真实运行为基线，减去 5 个百分点作为防退化阈值，按“嵌入模型、切分参数、语料版本”分别存放；报告中写明阈值来自基线，不代表绝对质量。退出码：0 通过，1 质量未达标，2 基础设施失败。
  - mock 模式：同一套流程在 mock 模型上运行，用于 CI 检查评测框架本身。
- KTD22. **混合检索。**
  - 新写入的 chunk 增加 `search_text` 列（正文，不含文档元数据头），在它上面建 n-gram 分词的全文索引，以适配中文；n-gram 的长度在实现时由评测对比决定。
  - 查询时向量与全文两路召回，用 LanceDB 内置的 RRF 融合；融合后套用与向量检索相同的“只认活动文档”过滤，过量召回以保证 topN。相似度阈值只作用于向量一路，在文档中说明。
  - 开关是工作区设置 `vectorSearchMode` 的新取值 `hybrid`，不需要数据库迁移。`search_text` 作为 chunk 列的一项由现有的 `ensureChunkColumns` 给旧表补列（旧行为空）；降级条件沿用 docId 覆盖判断的写法：表中存在 `search_text` 为空的行，或没有全文索引，就降级为纯向量并计数告警，需要重新入库才能完整使用混合检索。
  - 演示环境默认开启混合检索的判据：同一评测集上 Recall@5 至少提升 3 个百分点，且引用命中率与拒答正确率不下降；结果写入评测报告。

**CI、上游与文档**

- KTD23. **CI 与脚本的可移植性。** `env/bin/_ckb_env.sh` 增加 `CKB_RUNTIME`：`colima`（默认）保持现状；`docker` 用于 Linux 与 CI，不覆盖 Docker 上下文、不要求 Colima 虚拟机，uid 取 `CKB_UID` 或当前用户。GitHub Actions 分为 lint、单元测试、补丁检查、评测 mock 运行、端到端测试几个作业；最小权限（`contents: read`），第三方 action 按提交哈希固定，不使用任何密钥，失败时上传日志。另有每周一次的上游漂移检查。端到端作业在 amd64 上构建应用镜像，这一点此前从未验证，首次运行即为验证。
- KTD24. **跟进上游与公开 PR。** `scripts/upstream-sync.sh` 在临时工作区里取指定的上游提交，用三方合并应用 `patches/all.patch`，报告冲突文件与测试结果，不改动当前工作树；每周的 CI 作业对上游最新提交运行它，结果写进作业摘要。补丁 0001 的英文 PR 说明与提交分支在本地准备好；向上游公开提交会公开提交者身份与提交邮箱，因此在提交前停下，请用户确认使用的身份（例如 GitHub 的 noreply 邮箱）后再提交。
- KTD25. **许可证。** 仓库根目录新增 MIT 许可证，覆盖本项目自有的代码与文档；`upstream/anything-llm/` 下保留上游的 MIT 许可证；README 的许可与参与贡献两节同步修改。
- KTD26. **审计事件。** 文档内容查看与原件下载写入审计事件（用户、部门、文档、入口、key 前缀、关联 ID）；内容查看按“用户加文档”每 10 分钟合并为一条，原件下载每次都记。`/v1` 的管理类变更事件补上操作者与 key 前缀。审计事件同时写入结构化日志，以便运维转存到日志平台；上游允许管理员清空事件表，这一点写入残余风险。
- KTD27. **README 的对齐方式。** 第 1 步先把 README 改成与当前实现一致的说法；第 5 步完成后，再把对应的说法更新为新实现所能证明的更强说法。每个数字与说法都要能在仓库里找到出处。
- KTD28. **前端约定。** 新文案只在 en、zh、zh_TW 三个语言文件中写实际内容，其余 29 个语言文件写 `null`，`yarn translations:verify` 必须通过；调用记录的新状态要同步前端三处写死的状态清单；前端没有单元测试框架，界面行为由服务端测试、端到端测试与浏览器截图核对覆盖，不为本计划引入前端测试框架；没有经过截图核对的界面状态，不声称已验证。新增控件沿用上游现有的弹窗、提示与表格样式，键盘可达与焦点行为沿用这些组件的默认实现；界面只适配桌面端（已知限制）。每个新增的异步操作都要区分加载中、成功、失败、空四种状态，并防止重复提交。

### High-Level Technical Design

**执行顺序**

```mermaid
flowchart TB
  M[U1 合入 v0.1.1] --> A[规范整改 U2-U8]
  A --> B[生产四要素 U9-U15]
  B --> S1[第 1 步 U16-U17]
  S1 --> S2[第 2 步 U18-U20]
  S2 --> S3[第 3 步 U21-U22]
  S3 --> S4[第 4 步 U23-U24]
  S4 --> S5[第 5 步 U25-U28]
  S5 --> R2[U29 发布 v0.2.0]
  R2 --> S6[第 6 步 U30-U32]
  S6 --> R3[U33 发布 v0.3.0]
```

**启动顺序（KTD15）**

```mermaid
flowchart TB
  E[入口脚本：迁移前快照、迁移] --> N[node 启动：注册全部路由]
  N --> C1{密钥校验}
  C1 -->|失败| X78[退出 78]
  C1 --> C2{路由清单}
  C2 -->|生产模式有遗漏| X78
  C2 --> L{取得租约}
  L -->|超时仍被占用| X75[退出 75]
  L --> T[旧 key 升级、凭证迁移、工具调用对账]
  T --> W[启动索引 worker 与续约]
  W --> LS[开始监听]
  LS --> RD[就绪检查通过]
```

**工具调用状态机（KTD10）**

```mermaid
stateDiagram-v2
  [*] --> started: 写入记录（失败则不执行）
  started --> denied: 授权失败
  started --> credential_missing: 缺少本人凭证
  started --> approval_required: API 或 CLI 调用写工具
  started --> awaiting_approval: 写工具等待本人确认
  started --> executing: 只读工具
  awaiting_approval --> approval_rejected
  awaiting_approval --> approval_timeout
  awaiting_approval --> aborted: 会话中止
  awaiting_approval --> denied: 批准后复核失败
  awaiting_approval --> executing: 批准且复核通过
  executing --> succeeded
  executing --> failed
  executing --> timeout
  started --> interrupted: 进程崩溃（启动时对账）
  awaiting_approval --> interrupted: 进程崩溃（启动时对账）
  executing --> outcome_unknown: 进程崩溃（启动时对账）
```

**API key 的生命周期（KTD12）**

```mermaid
stateDiagram-v2
  [*] --> active: 创建（默认 90 天）
  active --> grace: 本人轮换
  grace --> expired: 宽限期结束
  active --> expired: 到期
  active --> revoked: 本人或管理员吊销
  grace --> revoked: 轮换时选择立即作废
  expired --> [*]: 保留期后清理
  revoked --> [*]: 保留期后清理
```

**可观测的数据流（KTD5–KTD9）**

```mermaid
flowchart TB
  RQ[请求进入] --> ID[关联 ID 中间件：沿用或生成 X-Request-Id]
  ID --> CTX[请求上下文：关联 ID、追踪 ID、用户、入口]
  CTX --> H[鉴权与业务处理]
  H --> LG[结构化日志：JSON 行带关联 ID]
  H --> MT[指标：内部端口 /metrics]
  H --> SP[追踪 span：仅在配置了 OTLP 端点时]
  H --> AU[审计：调用记录与事件日志带关联 ID]
  MT --> PR[Prometheus 拉取]
  SP --> OT[OTLP 收集端，例如 Jaeger]
  RD[就绪检查] --> DB[(数据库)]
  RD --> VD[(向量库)]
  RD --> WK[worker 心跳与租约]
```

**备份与恢复（KTD16）**

```mermaid
flowchart TB
  B1[备份：停止应用] --> B2[打包数据，生成校验清单与密钥指纹]
  B2 --> B3[临时目录原子改名并写完成标记]
  B3 --> B4[启动应用]
  R1[恢复：校验清单哈希与完成标记] --> R2{密钥指纹一致}
  R2 -->|否| R9[停止，退出 3，不改动数据]
  R2 -->|是| R3[停止应用，当前数据移入回滚目录]
  R3 --> R4[解包并启动]
  R4 --> R5{自动校验通过}
  R5 -->|否| R8[报告差异并给出回滚命令]
  R5 -->|是| R6[恢复完成]
```

**评测的一次运行（KTD21）**

```mermaid
flowchart TB
  E1[建评测专用部门、用户与 key] --> E2[上传语料并入队]
  E2 --> E3{全部任务成功且文档数符合预期}
  E3 -->|否| EX2[退出 2：基础设施失败，保留现场]
  E3 -->|是| E4[逐题检索，按 docId 判命中]
  E4 --> E5[回答题调用对话接口，判引用与关键事实]
  E5 --> E6[汇总指标并与阈值比较]
  E6 -->|泄露大于 0 或低于阈值| EX1[退出 1：质量未达标]
  E6 -->|通过| EX0[退出 0，写出报告]
```

**OIDC 登录（KTD20）**

```mermaid
sequenceDiagram
  participant B as 浏览器
  participant S as 服务端
  participant I as 身份提供方
  B->>S: GET /api/auth/oidc/login
  S->>S: 生成 state、nonce、PKCE，存入内存（10 分钟）
  S-->>B: 302 跳转到 IdP
  B->>I: 登录
  I-->>B: 302 带 code 回到回调地址
  B->>S: GET /api/auth/oidc/callback
  S->>I: 用 code 与 PKCE 换取令牌
  S->>S: 校验 ID token，按 (iss, sub) 找到或创建用户，同步角色与部门
  S-->>B: 302 到 /sso/oidc，带一次性临时令牌
  B->>S: 用临时令牌换取会话 JWT
```

### Rollout and Rollback

| 开关 | 默认值 | 打开后的效果 | 回滚 |
|---|---|---|---|
| `CKB_FORBID_MANAGER_ROLE` | 开启 | 禁止分配 manager，存量 manager 按普通员工对待 | 设为 false 恢复上游行为 |
| `OIDC_ENABLED` | 关闭 | 登录页出现企业登录 | 关闭即可；已建的 OIDC 账号保留，可由管理员停用 |
| 工作区 `vectorSearchMode=hybrid` | 不开启（演示环境按评测结果决定） | 该部门使用混合检索 | 改回 default |
| `CORS_ALLOWED_ORIGINS` | 空（同源） | 对名单内来源返回跨域头 | 清空 |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | 空（不追踪） | 导出追踪 | 清空 |
| `METRICS_TOKEN` | 空 | 指标端点要求 Bearer | 清空 |
| `TRUST_PROXY` | 0 | 按代理之后的地址限流 | 设回 0 |
| `API_KEY_ALLOW_NO_EXPIRY` | 关闭 | 管理员可创建不过期的 key | 关闭；已创建的 key 不受影响 |

数据库迁移只增不删；回滚到旧版本需要用迁移前的快照或备份恢复（KTD16），在部署说明与值班手册中写明。

### Architecture Posture

新增的每个模块都先查过现有能力，结论如下：

| 新增面 | 姿态 | 查过的现有能力与归属 | 理由 |
|---|---|---|---|
| 请求上下文与关联 ID（KTD5） | extend | `server/utils/MCP/identity.js` 已用 `AsyncLocalStorage` | 沿用同一机制，新建独立的请求级存储，不与 MCP 身份透传混用 |
| 结构化日志（KTD9） | extend | `server/utils/logger/index.js`（winston，生产态覆盖 console） | 只增加 JSON 格式分支，保留上游的覆盖方式 |
| 指标与追踪（KTD6、KTD7） | new | 仓库内没有指标与追踪；`/api/utils/metrics` 是无鉴权的 JSON 摘要，不是指标 | 上游没有可扩展的归属；新模块只负责采集与导出，业务代码只调用埋点函数 |
| 就绪检查（KTD8） | new | `/api/ping` 只返回 `online:true`，被上游镜像的健康检查使用 | 存活与就绪语义不同，不改 `/api/ping` 以免影响上游的健康检查 |
| 启动任务与租约（KTD15） | compose | `server/utils/boot/index.js` 两份重复的 `listen` 回调；`DocumentIndexJob.requeueInterrupted` 的条件更新写法 | 把已有的启动步骤按顺序编排到监听之前，租约沿用任务表的条件更新模式；编排模块只负责顺序与失败传播 |
| 项目自有入口脚本（KTD15） | new | 上游 `docker/docker-entrypoint.sh` 不转发信号 | 不改上游文件，用编排覆盖入口；迁移与进程启动的命令与上游一致 |
| 路由清单（KTD13） | extend | `apiAccess.js` 的 `withLevel` 与 `/v1` 清单测试 | 把同样的思路推广到全站，但不给上游路由逐条打标记，只识别已知的鉴权中间件 |
| 限流（KTD17） | reuse | `express-rate-limit` 已是传递依赖 | 用成熟库，不自写计数器；只补“按业务结果计数”的判断 |
| 跨域（KTD18） | extend | `server/index.js` 的 `cors({ origin: true })`；嵌入组件自带来源白名单 | 收紧全局配置，嵌入组件的机制不动 |
| 凭证认证加密（KTD19） | new | 上游 `EncryptionManager`（AES-256-CBC，上游其他数据也在用） | 修改上游类的影响面太大；新模块只服务本项目的员工凭证，复用同一组密钥 |
| 统一脱敏（U6） | extend | `server/models/toolCallLog.js` 的 `redact` 与 `previewOf` | 抽成共享函数，调用记录、日志、返回给模型的文本共用一份规则 |
| manager 的运行时降级（KTD14） | extend | `server/models/user.js` 的角色校验是唯一的写入收口 | 写入处禁止、载入处降级，两处都落在已有的收口上 |
| OIDC（KTD20） | new | 上游 Simple SSO（只对已有用户签发临时令牌）；`TemporaryAuthToken` | 登录协议是新边界；会话签发复用临时令牌机制，不另造会话 |
| mock 身份提供方（KTD20） | new | 现有 mock-llm、mock-mcp 的服务形态 | 沿用本项目 mock 服务的结构与故障注入方式 |
| 评测框架（KTD21） | compose | `tests/e2e/lib/client.mjs`、`demo/make-docs.py`、`/v1` 的检索与对话接口 | 复用客户端与 PDF 生成，评测只负责编排、判定与报告，不复制接口逻辑 |
| 混合检索（KTD22） | extend | `server/utils/vectorDbProviders/lance/index.js` 的检索入口与活动文档过滤；工作区的 `vectorSearchMode` | 在同一入口增加一种模式，过滤逻辑共用 |
| 备份恢复（KTD16） | new | 只有 `docs/startup.md` 的文字步骤 | 运维脚本是新边界；打包与校验复用 devbox 镜像，不新增镜像 |

**入口对等（来自入口对等性分析）：**

- 网页与 `/v1` 都能做：查看当前 key 的到期时间、查询调用记录（同一实现，员工只看本人）。
- 只在网页：创建与轮换 key、设置工具凭证、写工具的审批、OIDC 登录。理由是这些操作要么产生密钥明文，要么要求本人在场。
- 管理员在网页与 `/v1` 都能做：列出与吊销 key、查看全员调用记录；代发 key 只在网页。
- 所有入口一致：关联 ID、限流的响应格式、模型白名单、manager 禁止。

### Interface Contracts

| 接口 / 模式 | 使用方 | 规范产物 | 契约要点 | 兼容性 | 验证 |
|---|---|---|---|---|---|
| `GET /v1/auth/key`（新增） | 官方 CLI 用户、脚本 | `server/endpoints/api/` 下的新文件；`server/swagger/openapi.json`（由 `swagger/init.js` 生成），U28 负责 | 返回当前 key 的前缀、名称、创建时间、到期时间、最近使用时间、所属用户名；不返回密钥 | 新增 | 路由清单测试、jest、e2e |
| `GET /v1/admin/api-keys`、`POST /v1/admin/api-keys/:id/revoke`（新增） | 管理员脚本（离职批量吊销） | 同上，U28 | 管理员级别；可按用户与状态筛选；吊销为软吊销并写审计事件 | 新增 | 同上 |
| API key 校验失败的响应 | CLI、脚本 | `server/utils/middleware/validApiKey.js`，U28 | 已吊销与已过期返回 401 与 `code`；未知 key 仍为 403 | 已吊销 key 原为 403（记录被删除），改为 401：行为变化，写入 CHANGELOG | jest、e2e |
| `/v1/workspace/:slug/vector-search` 响应 | 评测、API 使用方 | `server/endpoints/api/workspace/index.js`，U21 | 每条结果增加 `docId`、`page`、`chunkStart`、`chunkEnd` | 只增字段 | jest、e2e、评测 |
| 调用记录的状态集合 | 网页调用记录页、`/v1/tool-call-logs` 使用方 | `server/models/toolCallLog.js`，U26 | 新增 `started`、`awaiting_approval`、`executing`、`aborted`、`interrupted`、`outcome_unknown`；响应中的 `statuses` 字段同步 | 只增取值 | jest、e2e |
| `GET /api/ready`（新增） | 编排的健康检查、运维 | `server/utils/observability/` 下的新文件，U10 | 公开；只返回布尔结果；200 或 503 | 新增 | jest、e2e |
| 指标端点（新增，内部端口） | Prometheus 或运维 | 同上，U10 | `METRICS_PORT` 上的 `/metrics`；可选 Bearer 校验；不向宿主机发布 | 新增 | e2e 中抓取并断言关键指标存在 |
| OIDC 路由（新增） | 浏览器 | `server/endpoints/` 下的新文件，U30 | `/api/auth/oidc/login`、`/api/auth/oidc/callback`、`/api/request-token/sso/oidc` | 新增，默认关闭 | jest、e2e（mock 身份提供方） |
| 环境变量 | 部署者 | `env/app.env.example`、`docs/operations/deployment.md` | 本计划新增的变量全部写入模板与部署说明，并说明默认值 | 只增 | 文档路径检查与端到端环境 |
| `env/bin/eval` 的退出码 | CI、发布者 | `env/bin/eval`，U21 | 0 通过、1 质量未达标、2 基础设施失败 | 新增 | CI 评测 mock 作业 |
| 备份清单格式 | 恢复脚本 | `env/bin/backup` 与 `env/bin/restore`，U12 | 文件哈希、迁移名、镜像摘要、嵌入模型、密钥指纹、完成标记 | 新增 | 恢复演练 |

**对已发布行为的变化（全部写入 CHANGELOG）：**

| 变化 | 新行为 | 回退方式 |
|---|---|---|
| 已吊销的 key | 由 403 变为 401 `api_key_revoked` | 无（吊销语义本身） |
| 设置 manager 角色 | 网页与 `/v1` 返回 400 | `CKB_FORBID_MANAGER_ROLE=false` |
| `update-embeddings` 的参数 | 非字符串数组、超过 500 项或单项超过 1024 字符返回 400 | 分批提交 |
| 文档上传 | 超过 `DOCUMENT_UPLOAD_MAX_MB`（默认 100）返回 413 | 调大该变量 |
| key 的数量与名称 | 每人有效 key 不超过 20 把，名称 1 到 64 字符 | 吊销不用的 key |
| 对话列表的 `limit` | 上限 1000 | 分页 |
| 跨域 | 未配置时 `/api` 不返回跨域头（嵌入组件与浏览器扩展不变） | 设置 `CORS_ALLOWED_ORIGINS` |
| 不带模型参数的对话 | 工作区实际生效的默认模型不在白名单内时返回 403 | 调整白名单或默认模型 |
| 读取安全配置失败 | 返回 503，不再按单用户放行 | 无（安全修复） |
| 登录与 key 校验 | 超过失败次数返回 429 | 等待窗口结束 |

### Assumptions

用户授权直接执行、不逐项确认，因此下面这些由计划推断的默认值没有经过用户逐项确认，执行中如发现不合适可以调整，并在报告中说明：

- 新 API key 默认 90 天、最长 365 天、轮换宽限 24 小时（以分钟配置）；存量 key 不回填到期时间；吊销改为软吊销。
- 工具调用对所有工具一律“记录写不进去就不执行”（KTD10）。
- OIDC 默认关闭；与本地登录并存；同步不删除手工成员关系；OIDC 会话 12 小时；不做定时同步；未设置准入组时，所有能在 IdP 登录的用户都能建立一个没有部门的账号。
- 第二个实例等待一个租约周期后退出，而不是立即退出。
- 备份默认不包含密钥；恢复时密钥指纹不一致默认停止。
- 跨域默认同源；指标端点在内部端口、不发布到宿主机。
- 评测语料为合成的中文文档，规模为两个部门各约 20 份文档、约 160 道题；阈值以首次真实运行为基线。
- 演示环境是否默认开启混合检索由评测结果决定。
- v0.2.0 与 v0.3.0 完成验证后推送 `main` 与标签，并在 GitHub 上创建发布；中途为运行 CI 推送功能分支。用户已授权直接进行包括 README、许可证与 CI 在内的六步。
- 上游 PR 的公开提交需要用户另行确认（KTD24）。

### Evidence & Limitations

- **规范审计：** 7 个子系统，每个由一名审计员与一名质疑者完成，只读，基于当前 HEAD `dc32749`（工作区干净）。86 条发现全部复核，46 条被降级（其中 1 条只收窄了描述、等级不变，所以附录 A 中标注“原 Px”的是 45 条）、39 条确认、1 条无法判断、0 条被推翻。附录 A 列出每条的处置。
- **落点侦察：** 路由、用户与登录、工具审计、模型与 key、入库旁路与单实例、可观测、部署、评测设施、LanceDB、前端共 10 个主题，另有 8 条流程的边界分析与一份入口对等性分析。这些结论在实现时需要按当前源码复核；其中标为推断的（例如 SQLite 的日志模式、PID 1 的 bash 是否转发信号、LanceDB 的 n-gram 默认长度、无全文索引时的查询行为）在对应单元中先验证再实现。
- **依赖核实：** 2026-11-27 在隔离环境内向 npm 官方源查询：`prom-client` 15.1.3（CommonJS）、`express-rate-limit` 8.7.5（提供 CommonJS 导出，peer 要求 express ≥ 4.11）、`openid-client` 6.9.1（纯 ESM，依赖 `jose` 与 `oauth4webapi`）、`jose` 6.2.18（纯 ESM）、OpenTelemetry 的 2.x 一组（`sdk-trace-node` 2.12.1 要求 `@opentelemetry/api` 低于 1.10；`exporter-trace-otlp-http` 0.223.2 要求 `@opentelemetry/api` 1.3 以上）与 3.x 一组（要求 api 1.10），两组不能混用。服务端已有 `winston` 3.13 与 `uuid` 9。
- **镜像与模型核实：** `ollama/ollama`、`ghcr.io/ggml-org/llama.cpp:server`、`jaegertracing/jaeger` 都提供 arm64 与 amd64。Hugging Face 上存在 `Qwen/Qwen2.5-1.5B-Instruct-GGUF`（Apache-2.0，有 Q4_K_M）、`Qwen/Qwen2.5-0.5B-Instruct-GGUF` 与 `intfloat/multilingual-e5-small`（MIT）。AnythingLLM 原生嵌入引擎内置的中文模型是 `MintplexLabs/multilingual-e5-small`（约 487 MB），首次使用时联网下载。
- **资源：** 隔离虚拟机 4 vCPU、内存约 4.9 GB、当前可用约 3.2 GB、无 swap、arm64。真实模型评测的内存余量要在执行时用 `free -m` 确认。
- **未验证：** 应用镜像在 amd64 上的构建与端到端测试；Linux 宿主上 uid 与文件权限的实际表现；LanceDB 0.30.0 全文索引的中文召回表现。这些分别由 U20 与 U31 首次验证。

### Implementation Scope Boundaries

**考虑过但不做的（附录 A 中的对应条目）：**

- frontend-4（两个管理员同时编辑同一设置时后写覆盖前写）：这是上游所有设置表单的统一语义，单实例的企业内部部署中频率低。若出现多管理员并发编辑的投诉再处理。
- indexing-9（文档库删除先删文件再改数据库）：上游顺序；失败时接口返回 500、重试安全。
- ops-12（devbox 以读写方式挂载整个仓库）：devbox 是本地开发容器，仓库里的密钥只是本地演示用的；生产密钥从不进入仓库。
- identity-11、identity-12：复核结论为无需单列；identity-12 的优雅停止由 U11 覆盖。

**不在本计划内的改造：** 继承入口（浏览器扩展、聊天附件、监视文档同步）改走索引任务表；单用户模式的权限语义；Telegram 与社区 Hub 的功能。

### Deferred to Implementation

- Express 4.22 路由栈的确切结构、express-ws 的 WebSocket 路由形态，以及生产模式下静态资源与 SPA 兜底在路由栈中的表现（U25 先写一个枚举脚本确认）。
- `openid-client` 在 Node 24 下以动态 `import()` 加载的实际行为（U30）。
- OpenTelemetry 2.x 一组的精确补丁版本，以 `npm ls` 无 peer 冲突为准（U10）。
- LanceDB 全文索引的 n-gram 参数、无索引时的查询行为、新写入行是否需要 `optimize()` 才能被检索到（U31 先做小实验）。
- 嵌入模型首次下载在隔离环境内是否可达；不可达时改为预先下载到评测卷（U22）。
- PID 1 的信号转发是否需要 `init: true` 以外的处理（U11 实测 `docker stop` 的耗时与退出码）。
- `anythingllm-router` 作为提供方时，如何把路由选出的模型纳入白名单（U27：能约束就约束，不能约束就在白名单非空时拒绝 router）。

### Sequencing

- 规范整改（U2–U8）彼此基本独立，但 U3、U4、U5、U6 都改服务端，涉及数据库迁移的单元（U4 的部分唯一索引）要串行执行，避免迁移时间戳与 `schema.prisma` 冲突。
- 生产四要素中，U9 是 U10 的前提；U11 的启动顺序重构是 U12（入口脚本的迁移前快照）、U14（启动时迁移凭证）、U25（启动时路由检查）、U26（启动时对账）的前提。
- 第 2 步的 CI（U20）依赖 U19 的脚本可移植；之后的每个单元都应在 CI 上通过。
- 第 3 步的评测（U21）依赖 vector-search 的新字段；U22 依赖 U21；U31 的混合检索对比依赖 U22 的基线。
- 第 5 步中，U26 依赖 U9（关联 ID）与 U11（租约之后的对账时机）；U28 的迁移与 U26 的迁移要串行。
- 所有涉及数据库迁移的单元：U4、U11、U26、U28、U30。迁移按单元顺序生成，每个迁移只新增表、列或索引，不删除数据。U14 只在启动时重新加密已有数据，不产生 schema 迁移。

### System-Wide Impact

- **服务端：** in-scope。中间件链（关联 ID、限流、跨域、错误处理）、启动流程、工具调用链、模型选择、API key 校验都有改动。
- **数据：** in-scope。新增表 `instance_leases`、`user_identities`；新增列（API key 三列、调用记录的关联 ID 与参数哈希与更新时间、`document_index_jobs.interruptions`、`workspace_users.source`）；新增部分唯一索引。全部只增不删；迁移前自动快照数据库。
- **接口契约：** in-scope。见 Interface Contracts 与其后的行为变化清单；每一项都写入 CHANGELOG。
- **前端：** in-scope。API key 的到期与轮换、调用记录的新状态、角色下拉、OIDC 登录按钮与回调页、混合检索选项、错误与空状态的区分。
- **运维与部署：** in-scope。入口脚本、编排、备份恢复、指标、追踪、就绪检查、值班手册、生产部署说明。
- **CLI：** out-of-scope: 官方 CLI 不改；它从服务端得到新的错误原因与关联 ID。
- **Agent 与工具：** in-scope。白名单覆盖 Agent；工具调用状态机；审批卡不再可编辑参数。
- **验证：** in-scope。新增恢复演练、租约冲突测试、评测、CI。

### Risks & Dependencies

| 风险 | 影响 | 缓解 |
|---|---|---|
| 与上游的差异继续扩大 | 跟进上游的成本上升 | 新逻辑放新文件；U24 每周检查漂移；all.patch 每个版本都在纯净上游上验证 |
| 应用镜像在 amd64 上构建失败 | CI 的端到端作业无法运行 | U20 首次运行即验证；失败时先修构建，必要时端到端作业改用 arm64 运行器并在 README 注明 |
| 真实模型的内存不够 | 评测无法跑完 | 先用 1.5B 量化模型；评测时停掉不需要的 mock 服务；仍不够则用 0.5B 并在报告中注明 |
| 启动时的路由检查误判 | 服务无法启动 | 开发模式只告警；CI 中先运行同一检查；公开名单每项写明理由 |
| 工具调用一律先记后执行 | 数据库故障时工具不可用 | 这是有意的取舍（KTD10）；指标与就绪检查让故障可见 |
| 软吊销改变已吊销 key 的状态码 | 依赖 403 的脚本 | 写入 CHANGELOG 与 README；官方 CLI 只显示错误文本，不受影响 |
| 限流误伤同一出口的员工 | 正常员工被短时阻止 | 只按失败计数、成功不计；按“IP 加用户名”计数；阈值可配置 |
| 单实例租约的时钟问题 | 虚拟机休眠恢复后时钟跳变 | 只用一个时钟源；续约失败即退出，宁可多等一个 TTL |
| GitHub Actions 分钟数 | 私有仓库的免费额度 | 端到端作业有超时；文档与 Markdown 改动不触发端到端作业 |

---

## Implementation Units

| U-ID | 标题 | 主要文件 | 依赖 |
|---|---|---|---|
| U1 | 合入 v0.1.1 并建立工作分支 | `README.md`、`CHANGELOG.md` | — |
| U2 | 异步错误兜底与默认拒绝 | `server/utils/middleware/apiAccess.js`、`server/index.js`、新文件 `server/utils/http/asyncRoute.js`、`server/utils/boot/processGuards.js` | U1 |
| U3 | 身份与开发者 API 的规范整改 | `server/endpoints/api/admin/index.js`、`server/endpoints/admin.js`、`server/models/apiKeys.js`、`server/utils/boot/upgradeLegacyApiKeys.js` | U2 |
| U4 | 索引、一致性与入库路径的规范整改 | `server/models/documentIndexJob.js`、`server/utils/DocumentIndexWorker/index.js`、`server/utils/vectorDbProviders/lance/index.js`、新迁移 | U2 |
| U5 | 模型与对话链路的规范整改 | `server/utils/chats/stream.js`、`server/utils/chats/apiChatHandler.js`、`server/utils/helpers/modelSelection.js` | U2 |
| U6 | 工具调用链的规范整改 | `server/utils/MCP/`、`server/models/userMcpCredential.js`、新文件 `server/utils/security/redact.js` | U2 |
| U7 | 前端健壮性整改 | `frontend/src/components/WorkspaceChat/`、`frontend/src/pages/GeneralSettings/ApiKeys/` | U3、U6 |
| U8 | 运行脚本、mock 服务与测试辅助的规范整改 | `env/bin/`、`demo/seed.mjs`、`services/mock-*`、`tests/e2e/lib/`、`scripts/` | U1 |
| U9 | 可观测：请求上下文、关联 ID、结构化日志 | 新目录 `server/utils/observability/`、`server/utils/logger/index.js`、`server/index.js` | U2 |
| U10 | 可观测：指标、追踪、就绪检查 | `server/utils/observability/`、各埋点处、`env/compose.app.yml` | U9 |
| U11 | 部署：启动顺序、单实例租约、优雅停止、编排加固 | `server/utils/boot/`、新迁移、`env/app/entrypoint.sh`、`env/compose.app.yml` | U10 |
| U12 | 部署：备份与恢复、迁移前快照、恢复演练 | `env/bin/backup`、`env/bin/restore`、`env/app/entrypoint.sh`、`tests/e2e/backup-restore.sh` | U11 |
| U13 | 安全：密钥启动校验、限流、跨域、访问审计 | 新目录 `server/utils/security/`、`server/endpoints/system.js`、`server/utils/middleware/validApiKey.js` | U11 |
| U14 | 安全：工具凭证改用认证加密并迁移 | `server/utils/security/credentialCipher.js`、`server/models/userMcpCredential.js` | U11 |
| U15 | 值班手册、生产部署说明与威胁模型更新 | `docs/operations/`、`docs/architecture/threat-model.md` | U10–U14 |
| U16 | 禁止分配 manager 角色并处理存量 | `server/models/user.js`、`server/utils/security/effectiveRole.js` | U11 |
| U17 | README 与实现对齐、补全已知限制 | `README.md` | U16 |
| U18 | MIT 许可证 | `LICENSE`、`README.md` | U17 |
| U19 | 运行脚本支持 Linux 与 CI 模式 | `env/bin/_ckb_env.sh`、`env/compose*.yml` | U8、U11 |
| U20 | GitHub Actions 持续集成 | `.github/workflows/ci.yml`、`scripts/ci/` | U19 |
| U21 | 评测框架、中文评测集与 mock 模式 | 新目录 `eval/`、`env/bin/eval`、vector-search 新字段 | U20 |
| U22 | 真实模型评测环境与首次评测报告 | `env/compose.eval.yml`、`scripts/fetch-eval-models.sh`、`docs/validation/eval-report.md` | U21 |
| U23 | 上游 PR 的英文说明与待提交分支 | `docs/contributions/upstream-pr-user-scoped-api-keys.en.md`、`scripts/prepare-upstream-pr.sh` | U20 |
| U24 | 跟进上游的流程、脚本与定期漂移检查 | `docs/operations/upstream-sync.md`、`scripts/upstream-sync.sh`、`.github/workflows/upstream-drift.yml` | U20 |
| U25 | 启动时的全站路由访问清单检查 | `server/utils/security/routeInventory.js`、`server/utils/security/publicRoutes.js` | U11、U13 |
| U26 | 工具调用先记后执行、状态机与崩溃对账 | `server/utils/MCP/toolCall.js`、`server/models/toolCallLog.js`、新迁移 | U6、U9、U11 |
| U27 | 模型白名单覆盖全部对话路径 | `server/utils/helpers/modelSelection.js`、`server/utils/agents/` | U5 |
| U28 | API key 过期、软吊销、轮换与自查 | `server/models/apiKeys.js`、`server/utils/middleware/validApiKey.js`、新迁移、前端 key 页面 | U3、U13 |
| U29 | v0.2.0 文档、补丁、全量验证、审查与发布 | 文档、`patches/all.patch`、`CHANGELOG.md` | U2–U28 |
| U30 | 企业登录（OIDC）与 mock 身份提供方 | 新目录 `server/utils/auth/oidc/`、`services/mock-oidc/`、新迁移、前端登录页 | U29 |
| U31 | 混合检索与评测对比 | `server/utils/vectorDbProviders/lance/index.js`、工作区设置 | U22、U29 |
| U32 | 英文 README | `README.en.md` | U29 |
| U33 | v0.3.0 文档、补丁、全量验证、审查与发布 | 文档、`patches/all.patch`、`CHANGELOG.md` | U30–U32 |

表中路径省略了前缀 `upstream/anything-llm/`；各单元正文写全路径。

### U1. 合入 v0.1.1 并建立工作分支

**Goal:** `main` 包含已经验证的 v0.1.1，打上 `v0.1.1` 标签；在其上建立 v0.2.0 的工作分支。

**Requirements:** 前置条件，无直接需求。

**Dependencies:** 无。

**Files:**
- Modify: `README.md`（版本徽章由“v0.1.1 未发布”改为 v0.1.1）
- Modify: `CHANGELOG.md`

**Approach:**
- `main` 是 `feat/v0.1.1-followups` 的祖先，按快进合入；代码、补丁与测试自 v0.1.1 验证提交以来未变，只有文档提交。
- 打附注标签 `v0.1.1`；推送与 GitHub 发布在 U29 与 v0.2.0 一起进行。
- 从 `main` 建立 `feat/v0.2.0-production-readiness`。

**Test expectation:** none -- 只合入已验证的提交；用补丁检查与工作树指纹确认代码未变。

**Verification:** `main` 与 v0.1.1 验证提交的代码部分一致；`patches/0001-user-scoped-api-keys.patch` 的哈希未变。

### U2. 异步错误兜底与默认拒绝

**Goal:** 畸形请求只得到 4xx，路由异常得到不含堆栈的 5xx，进程不再被一个请求打崩；读取多用户模式失败时 `/v1` 拒绝而不是放行。

**Requirements:** R1、R2、R3（附录 A：identity-1、models-1、identity-2、models-12 的权限相关部分）。

**Dependencies:** U1。

**Files:**
- Modify: `upstream/anything-llm/server/utils/middleware/apiAccess.js`
- Modify: `upstream/anything-llm/server/utils/middleware/validApiKey.js`
- Modify: `upstream/anything-llm/server/utils/middleware/validatedRequest.js`、`upstream/anything-llm/server/utils/middleware/multiUserProtected.js`、`upstream/anything-llm/server/utils/middleware/validBrowserExtensionApiKey.js`、`upstream/anything-llm/server/endpoints/mobile/middleware/index.js`、`upstream/anything-llm/server/utils/agents/socketAuth.js`（读取多用户模式失败即拒绝）
- Modify: `upstream/anything-llm/server/index.js`（挂载错误处理中间件与进程级防护）
- Create: `upstream/anything-llm/server/utils/http/asyncRoute.js`
- Create: `upstream/anything-llm/server/utils/boot/processGuards.js`
- Create: `upstream/anything-llm/server/utils/security/multiUserMode.js`
- Test: `upstream/anything-llm/server/__tests__/utils/middleware/apiAccess.malformed.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/boot/processGuards.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/middleware/validApiKey.failClosed.test.js`
- Test: `tests/e2e/14-malformed-requests.test.mjs`

**Approach:**
- 按 KTD3 与 KTD4 实现。`apiAccess.js` 中每个异步中间件整体放进 try/catch；从请求体取 slug 的函数在请求体不是对象时返回明确的 400。
- 统一错误处理中间件挂在 `app.all("*")` 之前、全部路由之后，响应 `{ error, requestId }`（关联 ID 在 U9 接入前先留空字段）。
- 进程级防护在 `server/index.js` 顶部注册，计数器先用模块内变量，U10 改为指标。
- 按 KTD4，所有据多用户模式做鉴权判断的入口改用“读取失败即抛错”的读取函数，捕获后返回 503。

**Patterns to follow:** `upstream/anything-llm/server/utils/middleware/apiAccess.js` 现有的 `withLevel` 写法；`upstream/anything-llm/server/__tests__/endpoints/api/routeAccessInventory.test.js` 的假 router 录制方式。

**Test scenarios:**
- Covers AE1. 对每条从请求体取 slug 的 `/v1` 路由，分别发送 `text/plain` 正文 `x`、正文 `null`、非法 JSON：都返回 400，测试进程内没有未处理的拒绝。
- 路由处理函数抛出普通错误：返回 500，响应体不含堆栈，含 `requestId` 字段。
- 读取多用户模式时数据库抛错：`/v1`、网页路由（含角色中间件）、浏览器扩展与移动端路由都返回 503，Agent 握手被拒绝；都不进入单用户分支，不调用任何处理函数。
- `unhandledRejection` 触发时计数加一并写日志，进程不退出；`uncaughtException` 触发时调用注入的停止函数并以非零码退出（用替身验证）。
- 端到端：发送畸形请求后，`/api/ping` 正常，容器的启动时间不变。

**Verification:** 新测试通过；原有 jest 与端到端测试不受影响。

### U3. 身份与开发者 API 的规范整改

**Goal:** 修复审计在身份与开发者 API 子系统中确认的问题：管理操作可归因、吊销失败不再报成功、输入有边界、旧 key 升级失败可见。

**Requirements:** R3（附录 A：identity-3、identity-4、identity-5、identity-6、identity-9、identity-10、identity-13 的日志部分、models-9、migrations-1、migrations-4）、R8 的 `/v1` 审计部分。

**Dependencies:** U2。

**Files:**
- Modify: `upstream/anything-llm/server/endpoints/api/admin/index.js`
- Modify: `upstream/anything-llm/server/endpoints/api/workspace/index.js`
- Modify: `upstream/anything-llm/server/endpoints/api/document/index.js`
- Modify: `upstream/anything-llm/server/endpoints/api/workspace/documents.js`
- Modify: `upstream/anything-llm/server/endpoints/api/workspaceThread/index.js`
- Modify: `upstream/anything-llm/server/models/workspaceThread.js`
- Modify: `upstream/anything-llm/server/endpoints/admin.js`
- Modify: `upstream/anything-llm/server/endpoints/system.js`
- Modify: `upstream/anything-llm/server/endpoints/userApiKeys.js`
- Modify: `upstream/anything-llm/server/models/apiKeys.js`
- Modify: `upstream/anything-llm/server/utils/boot/upgradeLegacyApiKeys.js`
- Modify: `upstream/anything-llm/server/utils/DocumentIndexWorker/index.js`（替换上传的早退清理）
- Create: `upstream/anything-llm/server/utils/security/auditActor.js`
- Test: `upstream/anything-llm/server/__tests__/endpoints/api/adminAudit.test.js`
- Test: `upstream/anything-llm/server/__tests__/models/apiKeys.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/boot/upgradeLegacyApiKeys.test.js`
- Test: `upstream/anything-llm/server/__tests__/endpoints/api/workspaceThread.slug.test.js`

**Approach:**
- `auditActor.js` 从 `response.locals` 取操作者 ID 与 key 前缀；`/v1` 的变更类路由（删除用户、改角色、停用、邀请、工作区与文档的增删改、MCP 服务增改）都带上它，缺失的事件补上。
- 管理端删除 key 检查返回结果，失败返回 5xx 且不写成功事件（U28 再改为软吊销）。
- 替换上传在 404、400、409 与 collector 离线的早退路径上删除已上传的文件。
- 对话列表的 `limit` 设上限 1000；key 名称限 1 到 64 个字符，每人有效 key 不超过 20 把；创建失败返回通用错误文案。
- 线程自定义 slug 冲突返回 409 与固定文案，不回传底层报错。
- 旧 key 升级：成功升级至少一把 key 后执行一次 `VACUUM`，清除空闲页中的旧明文；失败以错误级别记录（启动顺序与重试在 U11）。
- 认证失败（未知 key、停用、未绑定、旧 key 待确认）写一条只含 key 前缀与原因的结构化日志。

**Patterns to follow:** 本项目已有的 `MyApiKeys.revoke` 对结果的检查；`upstream/anything-llm/server/endpoints/api/workspace/documents.js` 中 replace-document 传 `userId` 的写法。

**Test scenarios:**
- 管理员 key 删除用户、改角色：事件日志中 `userId` 为操作者，元数据含 key 前缀。
- 管理员吊销 key 时数据库写失败：返回 5xx，没有 `api_key_deleted` 事件。
- 替换上传指向不存在的文档：返回 404，上传目录中没有遗留文件。
- `limit=100000000`：实际返回不超过 1000 条。
- key 名称为 65 个字符或第 21 把有效 key：返回 400；数据库错误时响应体不含 Prisma 原文。
- 自定义 slug 与其他工作区的线程冲突：返回 409，文案固定。
- 升级成功后 `VACUUM` 被调用一次；没有需要升级的 key 时不调用。

**Verification:** 新旧测试通过；e2e 12 与 20 仍通过。

### U4. 索引、一致性与入库路径的规范整改

**Goal:** 修复索引与一致性子系统中的问题：重复路径不再产生重复文档，崩溃型任务不会无限重试，取消与超时真正停止工作，输入与上传有边界。

**Requirements:** R3（附录 A：identity-7、identity-8、indexing-1 至 indexing-8、indexing-13、indexing-14、migrations-6、migrations-7、migrations-8 的任务表部分、models-10）。

**Dependencies:** U2。

**Files:**
- Modify: `upstream/anything-llm/server/models/documentIndexJob.js`
- Modify: `upstream/anything-llm/server/models/documents.js`
- Modify: `upstream/anything-llm/server/utils/DocumentIndexWorker/index.js`
- Modify: `upstream/anything-llm/server/utils/DocumentIndexWorker/namespaceLock.js`
- Modify: `upstream/anything-llm/server/utils/vectorDbProviders/lance/index.js`
- Modify: `upstream/anything-llm/server/endpoints/workspaces.js`
- Modify: `upstream/anything-llm/server/endpoints/api/workspace/index.js`
- Modify: `upstream/anything-llm/server/utils/files/multer.js`
- Modify: `upstream/anything-llm/collector/utils/files/index.js`（更正与事实不符的注释）
- Modify: `upstream/anything-llm/server/endpoints/mobile/utils/index.js`
- Modify: `upstream/anything-llm/server/utils/agents/aibitat/plugins/memory.js`
- Modify: `upstream/anything-llm/server/utils/helpers/chat/index.js`
- Modify: `upstream/anything-llm/server/prisma/schema.prisma`
- Create: `upstream/anything-llm/server/prisma/migrations/<时间戳>_index_job_hardening/migration.sql`
- Test: `upstream/anything-llm/server/__tests__/models/documentIndexJob.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/DocumentIndexWorker/index.test.js`
- Test: `upstream/anything-llm/server/__tests__/models/documents.lifecycle.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/vectorDbProviders/lance/memoryRows.test.js`
- Test: `tests/e2e/30-indexing.test.mjs`

**Approach:**
- 迁移：`document_index_jobs` 新增 `interruptions` 列（默认 0）；先把同一 (workspaceId, docpath) 下重复的活动 embed 与 replace 任务中较新的标为 cancelled，再建部分唯一索引（只覆盖 queued 与 processing 的 embed、replace）。只增不删。
- 入队前检查同一工作区中是否已有该路径的活动文档，有则不再入队并返回“已存在”；移除时删除该路径下的所有记录。
- 重启回收不再减少 `attempts`，改为增加 `interruptions`；超过 3 次标为 failed，原因写明“多次被重启打断”。
- 嵌入在每个分批之间检查取消标志与中止信号；取消与 purge 同时清理向量缓存；命名空间锁的等待设上限（超时按可重试失败处理）。
- `update-embeddings` 的 adds 与 deletes 必须是字符串数组，单次不超过 500 项、每项不超过 1024 个字符（网页与 `/v1` 两个入口）。
- 文档上传设大小上限 `DOCUMENT_UPLOAD_MAX_MB`（默认 100）。
- 移动端读取聊天改用带墓碑处理的统一读取方法。
- Agent 记忆写入时带记忆标记，活动文档过滤保留带标记的行；不带标记、也不在文档登记中的行仍被过滤。
- 同一旧版本只允许一个活动替换：在入队事务中按被替换的 docId 判重，并在调用 collector 之前占位。
- `fillSourceWindow` 的活动文档集合改为必填，缺省时不回填。
- 终态任务的保留：succeeded 与 cancelled 保留 30 天、failed 保留 90 天（环境变量可调），worker 每小时清理一次。
- purge 用尽重试后写一条错误级别事件，指标在 U10 接入。

**Execution note:** 先补一个能复现重复文档的测试，再改入队逻辑。

**Patterns to follow:** `upstream/anything-llm/server/models/documentIndexJob.js` 中 `claimNext` 的“条件 updateMany 且 count 为 1”写法；`upstream/anything-llm/server/utils/prisma/writeTransaction.js`。

**Test scenarios:**
- 对已入库成功的路径再次提交 adds：不新建任务，工作区中仍只有一条该路径的文档。
- 两个请求并发提交同一路径：只产生一个活动任务（部分唯一索引兜底，端到端测试在真实 SQLite 上验证）。
- 处理中的任务被重启回收 4 次：第 4 次后状态为 failed，原因为多次被打断；`attempts` 不变。
- 嵌入进行到第二批时请求取消：后续批次不再调用嵌入服务，向量缓存中没有该文档。
- 锁等待超过上限：本次尝试以可重试失败结束，不阻塞后续任务。
- adds 为字符串而不是数组、超过 500 项、某项超过 1024 字符：返回 400，没有任务被创建。
- 上传超过大小上限的文件：返回 413。
- 文档删除后、purge 完成前，移动端读取聊天：引用显示为已删除。
- 带记忆标记的向量行能被检索；不带标记且不在文档登记中的行仍被过滤。
- 同一旧版本的两个替换请求并发：只有一个被接受，另一个返回 409。
- 31 天前成功的任务被清理，89 天前失败的任务保留。

**Verification:** 新旧 jest 通过；e2e 30、31 通过；迁移在已有数据上可以重复执行。

### U5. 模型与对话链路的规范整改

**Goal:** 用量与审计记录写入实际生效的模型；模型调用有超时与重试上限；白名单原文只给管理员。

**Requirements:** R3（附录 A：models-3、models-4、models-5、models-7、models-8）。

**Dependencies:** U2。

**Files:**
- Modify: `upstream/anything-llm/server/utils/chats/stream.js`
- Modify: `upstream/anything-llm/server/utils/chats/apiChatHandler.js`
- Modify: `upstream/anything-llm/server/endpoints/chat.js`
- Modify: `upstream/anything-llm/server/endpoints/api/workspace/index.js`
- Modify: `upstream/anything-llm/server/utils/AiProviders/genericOpenAi/index.js`
- Modify: `upstream/anything-llm/server/utils/AiProviders/liteLLM/index.js`
- Modify: `upstream/anything-llm/server/endpoints/workspaces.js`
- Modify: `upstream/anything-llm/server/endpoints/api/workspace/models.js`
- Modify: `upstream/anything-llm/server/utils/helpers/modelSelection.js`
- Test: `upstream/anything-llm/server/__tests__/utils/helpers/modelSelection.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/chats/effectiveModel.test.js`
- Test: `tests/e2e/50-models.test.mjs`

**Approach:**
- 费用计算与审计事件取实际生效的 provider 与 model（经模型选择覆盖之后的值）；`/v1` 对话事件补上 `userId` 与 key 前缀。
- 两个 OpenAI 兼容 provider 创建客户端时设置超时（`LLM_REQUEST_TIMEOUT_MS`，默认 120000）与重试次数（`LLM_MAX_RETRIES`，默认 1）；同步对话在客户端断开时中止模型调用。
- 白名单原文与全实例的 provider 清单只返回给管理员；成员只得到允许的模型列表。
- provider 查找用 `Object.hasOwn`，`constructor` 一类的键返回 400。

**Patterns to follow:** `upstream/anything-llm/server/utils/chats/apiChatHandler.js` 中流式对话已有的“客户端断开即中止”写法。

**Test scenarios:**
- 员工选择模型 B 提问：审计事件与用量记录中的模型为 B，不是工作区默认模型。
- `/v1` 对话事件含调用者的 `userId` 与 key 前缀。
- mock 模型延迟超过超时：请求以超时错误结束，不再无限等待；重试次数不超过设置值。
- 成员调用模型列表接口：响应中没有白名单原文与 provider 清单；管理员可以看到。
- provider 为 `constructor`：返回 400 而不是 500。

**Verification:** 新旧测试通过；e2e 50 通过。

### U6. 工具调用链的规范整改

**Goal:** 工具报文不再进入日志，配置异常时默认拒绝，凭证输入与工具结果有边界，所有出口统一脱敏。

**Requirements:** R3（附录 A：tools-1、tools-3、tools-6、tools-7、tools-10、tools-12、tools-14，以及复核者补充的三项）。

**Dependencies:** U2。

**Files:**
- Modify: `upstream/anything-llm/server/utils/MCP/hypervisor/index.js`
- Modify: `upstream/anything-llm/server/utils/MCP/index.js`
- Modify: `upstream/anything-llm/server/utils/MCP/toolCall.js`
- Modify: `upstream/anything-llm/server/utils/MCP/access.js`
- Modify: `upstream/anything-llm/server/utils/MCP/identity.js`
- Modify: `upstream/anything-llm/server/models/userMcpCredential.js`
- Modify: `upstream/anything-llm/server/models/toolCallLog.js`
- Modify: `upstream/anything-llm/server/utils/agents/aibitat/plugins/http-socket.js`
- Modify: `upstream/anything-llm/server/endpoints/mcpServers.js`
- Create: `upstream/anything-llm/server/utils/security/redact.js`
- Test: `upstream/anything-llm/server/__tests__/utils/security/redact.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/MCP/toolCall.hardening.test.js`
- Test: `upstream/anything-llm/server/__tests__/models/userMcpCredential.test.js`

**Approach:**
- MCP 入站报文的日志只记方法名与请求 ID。
- 调用时重新检查被停用的工具，命中记为 denied。
- 工具结果在进入模型与生成预览之前按字节截断（`TOOL_RESULT_MAX_BYTES`，默认 256 KB），截断处注明。
- 凭证保存时只允许可见 ASCII、不含空白与控制字符；错误文本统一脱敏。
- MCP 配置解析失败或缺失时拒绝工具调用；非法的凭证请求头配置在保存时报错，凭证请求头不得使用保留的 `X-AnythingLLM-` 前缀。
- 脱敏函数抽到 `redact.js`，调用记录、服务日志、调试输出、返回给模型的错误文本都经过它，并补充常见令牌形态（Bearer、`token=`、`api_key=`、JWT 三段式、`sk-` 前缀）。
- 删除 MCP 服务时删除对应的员工凭证；服务 URL 变化时把凭证标记为需要重新确认。
- http-socket 版的审批函数接受“必须显式批准”参数，与 WebSocket 版一致。
- MCP 配置读取加缓存，写配置时失效。

**Patterns to follow:** 现有 `upstream/anything-llm/server/models/toolCallLog.js` 的 `redact` 与 `previewOf`。

**Test scenarios:**
- 一次工具调用之后，服务日志中没有工具返回的正文，只有方法名与请求 ID。
- 管理员在会话进行中停用某工具：下一次调用记为 denied，mock MCP 没有收到请求。
- 工具返回 1 MB 文本：传给模型的结果不超过上限并带截断说明；预览生成没有处理全文。
- 保存含换行或全角字符的凭证：返回 400，错误文本不含原值。
- 配置文件损坏：工具调用被拒绝，原因明确。
- 凭证请求头名配置为 `X-AnythingLLM-User`：保存时报错。
- 脱敏覆盖 JWT、`sk-` 前缀、`api_key=` 与 Bearer 四种形态，正常文本不被误遮。
- 删除 MCP 服务后，该服务的员工凭证不复存在；修改 URL 后凭证状态为“需要重新确认”。

**Verification:** 新旧 jest 通过；e2e 60、61 通过。

### U7. 前端健壮性整改

**Goal:** 前端在失败、断线、并发操作下给出真实状态，不再把失败显示成成功或空列表。

**Requirements:** R3（附录 A：frontend-1、frontend-2、frontend-3、frontend-5 至 frontend-10，以及复核者补充的两项）。

**Dependencies:** U3、U6。

**Files:**
- Modify: `upstream/anything-llm/frontend/src/pages/GeneralSettings/ApiKeys/ApiKeyRow/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/pages/GeneralSettings/ApiKeys/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/pages/GeneralSettings/ApiKeys/AssignOwnerModal/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/utils/chat/agent.js`
- Modify: `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/ToolApprovalRequest/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/ToolCallStatus/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/components/Modals/ManageWorkspace/Documents/WorkspaceDirectory/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/components/Modals/ManageWorkspace/Documents/WorkspaceDirectory/IndexJobs/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/Citation/DocumentViewerModal.jsx`
- Modify: `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/WorkspaceModelPicker/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/components/UserMenu/AccountModal/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/pages/WorkspaceSettings/AgentConfig/AllowedMcpServers/index.jsx`
- Modify: `upstream/anything-llm/frontend/src/models/mcpCredentials.js`
- Modify: `upstream/anything-llm/frontend/src/locales/`（en、zh、zh_TW 写实际文案，其余写 null）

**Approach:**
- 吊销 key 根据返回结果决定是否移除该行，失败时保留并提示，成功后重新拉取列表。
- socket 关闭时，非终态的工具卡片转为“连接中断，结果未知，请查看调用记录”；审批先发送决定、以服务端回执为准再改卡片状态；发送失败或断线时提示并禁用按钮。
- 索引任务面板：新出现的已完成任务也触发文档列表刷新；轮询加在途保护、页面隐藏时暂停、失败时指数退避、卸载时取消。
- 列表加载失败与空列表分开显示，并提供重试（API key、MCP 白名单、模型白名单）。
- 原件打开与下载加超时与取消，弹窗被拦截时提示。
- 模型选择器的显示与发送共用同一来源，存储键带用户标识。
- 所有提交入口统一经过在途守卫。
- MCP 凭证接口遇到非 JSON 的网关错误时显示“服务暂不可用”。

**Test scenarios:** 前端没有单元测试框架（KTD28），以下场景在运行中的应用里用浏览器核对并截图：
- 工具卡片处于“运行中”时关闭 WebSocket（停止 Agent 会话）：卡片变为“连接中断，结果未知”，并给出调用记录的入口。
- 审批卡点击批准时 socket 已断开：按钮被禁用并提示发送失败，卡片不显示“已批准”。
- 让吊销 key 的请求失败（停掉应用后点击吊销）：该行保留并显示错误；恢复后重新拉取列表。
- API key 列表加载失败：显示错误与“重试”，而不是“没有 key”。
- 索引任务在两次轮询之间完成：文档列表在下一次轮询后刷新。
- 快速连点两次提交按钮（新建 key、分配所有者）：只发出一次请求。

**Verification:** `yarn lint` 与前端构建通过；`yarn translations:verify` 通过；四种界面状态的截图存入 `docs/validation/ui/`。

### U8. 运行脚本、mock 服务与测试辅助的规范整改

**Goal:** 脚本失败时不留下半成品，环境脚本不会被并发执行打乱，测试辅助代码有超时与清理。

**Requirements:** R3（附录 A：ops-4 至 ops-10、ops-13、ops-14，以及复核者补充的四项）。

**Dependencies:** U1。

**Files:**
- Modify: `env/bin/app-init`、`env/bin/app-up`、`env/bin/app-reset`、`env/bin/e2e`、`env/bin/seed`、`env/bin/_ckb_env.sh`
- Modify: `demo/seed.mjs`
- Modify: `services/mock-llm/server.mjs`、`services/mock-mcp/server.mjs`
- Modify: `tests/e2e/lib/client.mjs`、`tests/e2e/lib/restart-phase.mjs`、`tests/e2e/restart-recovery.sh`
- Modify: `scripts/export-patches.sh`、`scripts/verify-patches.sh`
- Modify: `env/compose.app.yml`（anythingllm 依赖 mock-mcp）
- Modify: `env/devbox/Dockerfile`（加入 shellcheck）
- Create: `scripts/lint-shell.sh`
- Modify: `docs/startup.md`（旧 key 的 401 与 403 区分）

**Approach:**
- `app-init` 生成后断言文件中不含占位符、三个密钥长度合规，失败即退出；`app-up` 启动前做同样校验；对已有 `ckb.env` 的追加改为写临时文件再改名。
- `seed` 只接受本项目演示栈的主机名（或显式确认参数），只同步自己创建的账号的口令；`demo-keys.env` 先写临时文件再改名并设 600。
- 启用多用户模式并入 `app-up` 的第一步，失败即中止，缩短单用户无口令的窗口。
- 统一的带超时 fetch 包装用于 seed 与 e2e 客户端；e2e 设整体超时与单测超时。
- 重启恢复测试的准备阶段失败时回滚，清理步骤彼此独立并汇总错误。
- mock 服务先收集 Buffer 再解码并设请求体上限；mock-mcp 的调用记录加环形上限；清除故障时断言 2xx。
- 环境脚本用 `flock` 互斥；破坏性的默认行为（e2e 先清空存储）保留，但在输出中明确提示。
- 补丁导出先写临时文件再改名；`verify-patches.sh` 默认同时验证 0001 与 all.patch，并检查 0001 的哈希。
- shellcheck 加入 devbox 镜像，`scripts/lint-shell.sh` 检查 `env/bin/`、`scripts/`、`tests/e2e/*.sh`。

**Test scenarios:**
- 模板被改坏导致占位符未替换：`app-init` 失败并说明原因，不生成 `app.env`。
- `CKB_BASE_URL` 指向非演示栈：`seed` 拒绝执行。
- 两个 `env/bin/app-reset` 同时执行：后者等待或失败，不会交错执行。
- mock 服务收到超过上限的请求体：返回 413。
- 导出补丁中途被中断：原补丁文件完整。
- `scripts/lint-shell.sh` 对全部脚本无错误。

**Verification:** `scripts/lint-shell.sh` 通过；`env/bin/e2e` 与重启恢复测试通过。

### U9. 可观测：请求上下文、关联 ID、结构化日志

**Goal:** 每个请求有关联 ID，贯穿响应头、日志、审计事件；生产日志为 JSON 行。

**Requirements:** R4。

**Dependencies:** U2。

**Files:**
- Create: `upstream/anything-llm/server/utils/observability/requestContext.js`
- Create: `upstream/anything-llm/server/utils/observability/requestId.js`
- Modify: `upstream/anything-llm/server/utils/logger/index.js`
- Modify: `upstream/anything-llm/server/index.js`
- Modify: `upstream/anything-llm/server/endpoints/agentWebsocket.js`
- Modify: `upstream/anything-llm/server/utils/http/asyncRoute.js`（错误响应带关联 ID）
- Modify: `env/compose.app.yml`、`env/app.env.example`
- Test: `upstream/anything-llm/server/__tests__/utils/observability/requestContext.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/observability/requestId.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/logger/jsonFormat.test.js`
- Test: `tests/e2e/15-observability.test.mjs`

**Approach:** 按 KTD5 与 KTD9 实现。审计事件的元数据带关联 ID；调用记录表的关联 ID 列在 U26 的迁移中加入。

**Test scenarios:**
- 无入站 ID：响应头 `X-Request-Id` 为新生成的 UUID；入站 ID 合法时原样返回；入站 ID 含换行或超长时被替换。
- 并发的两个请求在异步调用链中各自读到自己的关联 ID。
- `LOG_FORMAT=json` 时日志是合法的 JSON 行，含 `request_id`；未设置时保持上游格式。
- 端到端：网页对话、`/v1` 对话、官方 CLI 的请求都在响应头中带关联 ID，并能在应用日志中搜到同一 ID。

**Verification:** 新测试通过；端到端测试通过。

### U10. 可观测：指标、追踪、就绪检查

**Goal:** 运维能从指标看到索引积压、越权拒绝、登录失败、模型与工具调用的状况；开启追踪后能看到一次对话的检索、模型调用、工具调用耗时；就绪检查反映真实状态。

**Requirements:** R5；附录 A：identity-13、indexing-13 的信号部分。

**Dependencies:** U9。

**Files:**
- Create: `upstream/anything-llm/server/utils/observability/metrics.js`
- Create: `upstream/anything-llm/server/utils/observability/tracing.js`
- Create: `upstream/anything-llm/server/utils/observability/readiness.js`
- Modify: `upstream/anything-llm/server/index.js`
- Modify: `upstream/anything-llm/server/utils/chats/stream.js`、`upstream/anything-llm/server/utils/chats/apiChatHandler.js`（模型调用埋点）
- Modify: `upstream/anything-llm/server/utils/agents/aibitat/providers/ai-provider.js`（Agent 用量汇聚点）
- Modify: `upstream/anything-llm/server/utils/vectorDbProviders/lance/index.js`（检索埋点）
- Modify: `upstream/anything-llm/server/utils/MCP/toolCall.js`（工具调用埋点）
- Modify: `upstream/anything-llm/server/utils/DocumentIndexWorker/index.js`（任务埋点与心跳）
- Modify: `upstream/anything-llm/server/utils/middleware/validApiKey.js`、`upstream/anything-llm/server/endpoints/system.js`（认证失败计数）
- Modify: `upstream/anything-llm/server/package.json`、`upstream/anything-llm/server/yarn.lock`
- Modify: `env/compose.app.yml`（内部指标端口、追踪变量、健康检查改用就绪检查）
- Create: `env/compose.observability.yml`（可选的 Jaeger，按摘要固定，内存上限 256 MB，界面绑定 127.0.0.1:13002）
- Test: `upstream/anything-llm/server/__tests__/utils/observability/metrics.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/observability/tracing.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/observability/readiness.test.js`
- Test: `tests/e2e/15-observability.test.mjs`

**Approach:**
- 按 KTD6、KTD7、KTD8 实现；指标目录见附录 B。
- 对话失败在 SSE 中以 abort 帧表达、HTTP 状态恒为 200，所以模型调用的成败按调用结果计数，不按 HTTP 状态。
- 追踪测试用 SDK 自带的内存导出器。
- 端到端测试从 devbox 经内部网络抓取指标端点；Jaeger 只在 `observability` 配置下启动，不进入默认栈。

**Test scenarios:**
- 一次成功对话后，`ckb_llm_requests_total{outcome="success"}` 增加，延迟直方图有样本；模型超时后 `outcome="timeout"` 增加。
- 越权访问其他部门：`ckb_authz_denials_total` 增加，标签不含用户标识。
- 3 个排队任务：`ckb_index_jobs{status="queued"}` 为 3，最老任务的等待秒数大于 0。
- 指标端点设置了 `METRICS_TOKEN` 时，不带令牌返回 401。
- 未设置追踪端点时不创建 SDK；设置后一次对话产生 HTTP、检索、模型调用三个 span，且父子关系正确；入站 `traceparent` 被沿用。
- 就绪检查：数据库不可用、worker 心跳超过 3 个周期时分别返回 503；注册一个返回失败的替身探针时返回 503；全部满足返回 200；响应中只有布尔值（租约与启动任务两项在 U11 注册并测试）。
- 处理中的索引任务持续 30 秒（mock 嵌入加延迟）：期间 `/api/ready` 一直为 200，因为心跳来自独立定时器。
- 端到端：抓取到附录 B 中的关键序列；`/api/ready` 返回 200。

**Verification:** 新测试通过；`npm ls` 无 peer 冲突；端到端测试通过。

### U11. 部署：启动顺序、单实例租约、优雅停止、编排加固

**Goal:** 启动任务在监听之前按顺序完成并在失败时明确退出；同一份数据只能有一个实例；停止时优雅退出；编排具备生产运行的基本约束。

**Requirements:** R7；附录 A：identity-12、indexing-12、migrations-5、ops-1、ops-2、ops-11。

**Dependencies:** U10。

**Files:**
- Modify: `upstream/anything-llm/server/utils/boot/index.js`
- Create: `upstream/anything-llm/server/utils/boot/runBootTasks.js`
- Create: `upstream/anything-llm/server/utils/boot/instanceLease.js`
- Create: `upstream/anything-llm/server/utils/boot/shutdown.js`
- Modify: `upstream/anything-llm/server/utils/DocumentIndexWorker/index.js`（排空与停止）
- Modify: `upstream/anything-llm/server/prisma/schema.prisma`
- Create: `upstream/anything-llm/server/prisma/migrations/<时间戳>_instance_leases/migration.sql`
- Create: `env/app/entrypoint.sh`
- Modify: `env/compose.app.yml`、`env/compose.yml`
- Modify: `services/mock-llm/Dockerfile`、`services/mock-mcp/Dockerfile`、`env/devbox/Dockerfile`（基础镜像按摘要固定）
- Test: `upstream/anything-llm/server/__tests__/utils/boot/instanceLease.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/boot/runBootTasks.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/boot/shutdown.test.js`
- Test: `tests/e2e/lease-conflict.sh`
- Modify: `tests/e2e/restart-recovery.sh`（改用 `docker stop` 并断言退出码与耗时）

**Approach:**
- 按 KTD15 实现。启动任务的顺序写死在 `runBootTasks.js`，HTTP 与 HTTPS 两条启动路径共用。
- 租约获取：事务内读取；没有记录则创建（主键冲突则重读）；已过期或持有者是自己则条件更新；否则等待重试。续约在独立的定时器上，不受单次索引尝试长短的影响。
- 入口脚本：`set -euo pipefail`；执行迁移；后台启动 collector 与 server 并记录进程号；`trap` 捕获 TERM 与 INT 并转发给两个子进程；用 `wait -n` 等待任一子进程退出，再向另一个转发 TERM 并等待其结束，以先退出者的退出码退出。
- 在就绪检查中注册租约与启动任务两个探针；`server/index.js` 中 `bootSSL` 的调用移到全部路由注册之后。
- 编排：`init: true`、`stop_grace_period: 45s`、`restart: unless-stopped`、`mem_limit`、`security_opt: [no-new-privileges:true]`、mock 服务 `cap_drop: [ALL]`、mock 服务加健康检查且 anythingllm 依赖其健康状态、`user` 取 `CKB_UID`。
- 新增的启动退出码（75 租约被占用、78 配置错误）写入值班手册（U15）。

**Execution note:** 先实测当前入口下 `docker stop` 的耗时与退出码作为对照，再改入口。

**Patterns to follow:** `upstream/anything-llm/server/models/documentIndexJob.js` 的条件更新；`tests/e2e/restart-recovery.sh` 与 `tests/e2e/lib/restart-phase.mjs`。

**Test scenarios:**
- Covers AE7. 同一卷上启动第二个实例：等待约一个租约周期后以 75 退出，日志含持有者的实例 ID 与最后心跳；第一个实例的就绪检查仍为 200。
- 续约时条件更新返回 0：实例停止 worker、就绪检查转为 503 并退出。
- 持有者崩溃（`docker kill`）后：租约在 TTL 后过期，新实例可以取得。
- 启动任务中旧 key 升级连续失败 3 次：进程以非零码退出，不开始监听。
- `docker stop`：退出码 0，耗时明显短于 `stop_grace_period`；处理中的索引任务要么完成、要么在下次启动时被重新入队，没有重复的 chunk。
- 启动顺序：监听开始之前，租约已取得、对账已完成（用替身记录调用顺序）。
- 就绪检查：未持有租约、启动任务未完成时分别返回 503。
- collector 进程被杀：容器退出并被重启策略拉起，而不是继续以无 collector 的状态运行。
- 续约时数据库抛出一次异常：实例在剩余 TTL 内重试成功，没有退出。

**Verification:** 新测试通过；租约冲突与重启恢复脚本通过；e2e 全部通过。

### U12. 部署：备份与恢复、迁移前快照、恢复演练

**Goal:** 运维可以一条命令备份、一条命令恢复，恢复前比对密钥、恢复后自动校验；升级迁移前自动保留数据库快照。

**Requirements:** R6；附录 A：ops-3、migrations-2、migrations-3（备份清单与密钥指纹部分）、migrations-9。

**Dependencies:** U11。

**Files:**
- Create: `env/bin/backup`
- Create: `env/bin/restore`
- Create: `scripts/backup-verify.py`（恢复后的校验，在 devbox 镜像中运行）
- Modify: `env/app/entrypoint.sh`（有待执行迁移时先快照数据库，保留最近 5 份）
- Modify: `env/compose.yml`（备份卷 `ckb_backups`）
- Create: `tests/e2e/backup-restore.sh`
- Modify: `docs/validation/api-key-upgrade-rehearsal.md`（补充失败注入与恢复的演练记录）

**Approach:**
- 按 KTD16 实现。打包与校验在一次性容器中进行：复用 devbox 镜像，只读挂载应用卷、读写挂载备份卷，不新增镜像。
- 清单中的密钥指纹取 SHA-256 的前 16 个十六进制字符；`--include-secrets` 时把密钥另写一个 600 权限的文件。
- 恢复：校验清单哈希与完成标记；比对密钥指纹；停止应用；把当前卷内容移到回滚目录；解包；启动；运行校验脚本；失败时给出回滚命令。
- 校验脚本：`PRAGMA integrity_check`、`document_vectors` 行数与各 LanceDB 表行数、每个活动文档都有向量、凭证可解密的数量（不输出明文）、就绪检查。

**Test scenarios:**
- Covers AE8. 备份后清空应用卷并恢复：文档、聊天、调用记录都在，工具凭证可解密，就绪检查为 200。
- 用另一套密钥恢复：在停止应用之前报告指纹不一致并以 3 退出，应用卷未被改动。
- 用另一套密钥恢复并显式确认接受“凭证将无法解密”：恢复完成，工具凭证的状态为“无法解密”，mock MCP 没有收到带凭证的请求。
- 备份包、清单与迁移前快照的权限为 600，所在目录为 700。
- 备份过程中被中断：没有完成标记，恢复拒绝使用该备份。
- 有待执行迁移时启动：`storage/backups/` 下出现迁移前快照；第 6 次时最老的一份被删除。

**Verification:** `tests/e2e/backup-restore.sh` 通过；演练记录更新。

### U13. 安全：密钥启动校验、限流、跨域、访问审计

**Goal:** 密钥配置错误时服务拒绝启动；登录与 key 校验的暴力尝试被限流；跨域只对配置的来源开放；文档访问留痕。

**Requirements:** R8；附录 A：tools-8、migrations-3。

**Dependencies:** U11。

**Files:**
- Create: `upstream/anything-llm/server/utils/security/secretsCheck.js`
- Create: `upstream/anything-llm/server/utils/security/rateLimits.js`
- Create: `upstream/anything-llm/server/utils/security/cors.js`
- Create: `upstream/anything-llm/server/utils/security/accessAudit.js`
- Modify: `upstream/anything-llm/server/index.js`
- Modify: `upstream/anything-llm/server/endpoints/system.js`（登录失败标记、恢复与重置口令）
- Modify: `upstream/anything-llm/server/endpoints/invite.js`
- Modify: `upstream/anything-llm/server/utils/middleware/validApiKey.js`（未知 key 计数）
- Modify: `upstream/anything-llm/server/endpoints/workspaceDocuments.js`、`upstream/anything-llm/server/endpoints/api/workspace/documents.js`（访问审计）
- Modify: `upstream/anything-llm/server/package.json`、`upstream/anything-llm/server/yarn.lock`
- Modify: `upstream/anything-llm/frontend/src/models/system.js`、`upstream/anything-llm/frontend/src/components/Modals/Password/MultiUserAuth.jsx`（显示 429 的重试时间）
- Modify: `env/compose.app.yml`、`env/app.env.example`
- Test: `upstream/anything-llm/server/__tests__/utils/security/secretsCheck.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/security/rateLimits.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/security/cors.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/security/accessAudit.test.js`
- Test: `tests/e2e/16-rate-limit-cors-audit.test.mjs`

**Approach:**
- 按 KTD17、KTD18、KTD26 实现。密钥校验作为启动任务的第一项，生产模式下缺失、为占位符或短于 32 个字符即以 78 退出；开发模式只告警。
- 登录处理函数在失败时设置 `res.locals` 标记，限流器据此判断，不依赖状态码。
- 访问审计的合并窗口用带上限的内存表（最多 10000 项，按时间淘汰）。
- 端到端测试栈设置 `TRUST_PROXY=1`；限流用例为每个场景使用专用的 `X-Forwarded-For` 地址与一次性用户名，测试结束后不影响其他用例与脚本。
- 生产模式下检测代理错配（KTD17），记录日志并设置指标。

**Test scenarios:**
- 生产模式下 `SIG_KEY` 缺失或为 `__GENERATE__`：启动以 78 退出，日志说明是哪一项。
- 同一 IP 加用户名连续 10 次错误口令：第 11 次返回 429 与 `Retry-After`，响应仍含 `valid:false`；中间一次成功登录不计入失败。
- 同一 IP 用不同用户名累计 50 次失败：返回 429。
- 用已过期或已吊销的 key 循环请求：不计入未知 key 的限流；未知 key 30 次后返回 429。
- `TRUST_PROXY=0` 时伪造的 `X-Forwarded-For` 不改变计数的来源；设为 1 时按最外层代理之后的地址计数。
- 生产模式、`TRUST_PROXY=0`、请求带 `X-Forwarded-For`：写一次错误日志，`ckb_proxy_misconfig` 为 1。
- 未设置 `CORS_ALLOWED_ORIGINS`：`/api` 的响应没有跨域头；嵌入组件在其白名单来源下仍可使用；设置后只对名单中的来源返回跨域头。
- 查看文档内容 3 次（10 分钟内）：只有一条审计事件；下载原件 2 次：两条事件；事件含用户、部门、文档、入口与关联 ID。

**Verification:** 新测试通过；e2e 全部通过，且限流用例之后运行的用例与脚本不受影响。

### U14. 安全：工具凭证改用认证加密并迁移

**Goal:** 工具凭证被篡改或密钥不一致时能被发现，不会把错误的值发给工具服务。

**Requirements:** R8；附录 A：tools-13。

**Dependencies:** U11。

**Files:**
- Create: `upstream/anything-llm/server/utils/security/credentialCipher.js`
- Create: `upstream/anything-llm/server/utils/boot/migrateCredentialCipher.js`
- Modify: `upstream/anything-llm/server/models/userMcpCredential.js`
- Modify: `upstream/anything-llm/server/utils/boot/runBootTasks.js`
- Modify: `upstream/anything-llm/frontend/src/components/UserMenu/AccountModal/index.jsx`（“无法解密，请重新填写”状态）与 locales
- Test: `upstream/anything-llm/server/__tests__/utils/security/credentialCipher.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/boot/migrateCredentialCipher.test.js`
- Test: `upstream/anything-llm/server/__tests__/models/userMcpCredential.test.js`

**Approach:** 按 KTD19 实现。scrypt 派生的密钥在模块内缓存，避免每次调用同步派生（附录 A：tools-13 的性能部分）。

**Test scenarios:**
- 加密后解密得到原文；密文任一字节被改：解密失败，状态为“无法解密”。
- 旧格式的密文能被读出；启动迁移后全部记录为 `v2:` 格式；再次运行迁移不改变任何记录。
- 用错误的 `SIG_KEY` 解密：状态为“无法解密”，工具调用记为 credential_missing 一类的明确原因，mock MCP 没有收到请求。
- 迁移中途数据库失败：事务回滚，记录保持旧格式且仍可读。
- 用错误密钥读取一批旧格式密文：没有一条被迁移为 `v2:`，全部为“无法解密”。

**Verification:** 新旧测试通过；e2e 60 通过；U12 恢复演练中“显式接受新密钥”的场景得到“无法解密”状态。

### U15. 值班手册、生产部署说明与威胁模型更新

**Goal:** 运维拿到文档就能部署、监控、处理告警、备份恢复；威胁模型覆盖本计划带来的变化与继承入口。

**Requirements:** R5、R6、R7、R8 的文档部分。

**Dependencies:** U10–U14。

**Files:**
- Create: `docs/operations/runbook.md`
- Create: `docs/operations/deployment.md`
- Modify: `docs/architecture/threat-model.md`
- Modify: `docs/architecture/architecture.md`
- Modify: `docs/startup.md`
- Modify: `env/app.env.example`

**Approach:**
- 值班手册按告警组织：索引队列积压、失败任务增加、越权拒绝激增、登录或 key 校验失败激增、全员 429（代理配置错误）、模型调用错误或延迟升高、工具调用失败、租约丢失、就绪检查失败、启动退出码 75 与 78、磁盘空间。每项写明含义、查询方式、处置步骤。离职与调岗的处置写明“管理员停用账号”的步骤与时限要求。路由清单与工具调用先记后执行相关的告警（例如审计写入失败）在 U25、U26 完成后由 U29 补入。
- 生产部署说明：反向代理与 TLS（含 Caddy 示例）、`TRUST_PROXY`、`CORS_ALLOWED_ORIGINS`、密钥管理、资源规格、备份计划与 RPO/RTO、升级步骤（备份、拉取、迁移、验证）、单实例约束、指标与追踪的接入、本计划新增的全部环境变量与默认值。
- 威胁模型：U10 至 U14 新增的控制（异步错误兜底、读取失败默认拒绝、限流、跨域、认证加密、租约、备份）对应到威胁条目；残余风险补充继承入口（嵌入组件只受配置 UUID 保护，来源白名单依赖可伪造的 Origin 头；浏览器扩展；移动端）、管理员可清空事件表、限流计数随重启清空、调用记录在未设保留期时永久保留且对管理员可见、上游未包装的异步处理函数在拒绝时会挂起请求。先记后执行与路由清单在 U29 补入。

**Test expectation:** none -- 文档；由文档路径检查与审查覆盖。

**Verification:** 文档中引用的路径、命令、环境变量都存在；审查通过。

### U16. 禁止分配 manager 角色并处理存量

**Goal:** 没有任何入口能把员工设为 manager；已有的 manager 不再能越过部门隔离。

**Requirements:** R9。

**Dependencies:** U11。

**Files:**
- Modify: `upstream/anything-llm/server/models/user.js`
- Create: `upstream/anything-llm/server/utils/security/effectiveRole.js`
- Modify: `upstream/anything-llm/server/endpoints/admin.js`（用户列表展示 `rawRole`）
- Modify: `upstream/anything-llm/server/utils/boot/runBootTasks.js`（启动时列出 manager 账号）
- Modify: `upstream/anything-llm/frontend/src/pages/Admin/Users/NewUserModal/index.jsx`、`upstream/anything-llm/frontend/src/pages/Admin/Users/EditUserModal/index.jsx`
- Test: `upstream/anything-llm/server/__tests__/models/user.role.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/security/effectiveRole.test.js`
- Test: `tests/e2e/90-acceptance-matrix.test.mjs`（新增矩阵行）

**Approach:** 按 KTD14 实现。降级在 `User.get` 与 `User.where` 的返回值上完成，只在内存中改写角色，不写库；`rawRole` 只读、不参与任何鉴权判断。`User._update` 等绕过校验的写入路径逐一检查是否会写入角色。

**Test scenarios:**
- Covers AE10. 网页 `/admin/users/new`、`/admin/user/:id` 与 `/v1/admin/users/new`、`/v1/admin/users/:id` 设置 manager：都返回 400，库中角色不变。
- 库中已有的 manager：经网页会话、`/v1` key、浏览器扩展 key、移动端令牌、Agent 握手载入时角色都为 default；工作区列表只含其所属部门；MCP 授权复核按普通员工判断；登录响应中的角色为 default；管理员的用户列表显示其原始角色为 manager。
- `CKB_FORBID_MANAGER_ROLE=false`：恢复上游行为（用于兼容测试）。
- 启动时库中有 2 个 manager：日志列出这 2 个账号。

**Verification:** 新测试通过；e2e 90 新矩阵行通过，原有矩阵行不变。

### U17. README 与实现对齐、补全已知限制

**Goal:** README 的每个说法都与此刻的实现一致，读代码的人找不到出入。

**Requirements:** R10。

**Dependencies:** U16。

**Files:**
- Modify: `README.md`
- Modify: `docs/architecture/threat-model.md`（与 README 用词一致）
- Create: `scripts/check-doc-paths.py`（把上一版本收尾时使用的文档路径检查纳入仓库，供本单元与之后的文档单元使用）

**Approach:** 按 KTD27 修改：
- “默认拒绝”改为“每条 `/v1` 路由都声明访问级别，漏声明由清单测试发现”，并注明 `GET /v1/system/env-dump` 沿用上游、不需要 key。
- “所有结果都进入审计记录”改为当前的真实行为（调用结束后写入，写失败只记日志）。
- “服务端对每次请求按白名单校验”改为“对指定了模型的请求校验”，并注明 Agent 使用工作区配置的模型。
- “可靠的索引”注明浏览器扩展与聊天附件转文档两条路径不经过任务表。
- 已知限制补充：原件保留与页码定位只支持 PDF 与 TXT；单用户模式不受新权限设计约束；嵌入组件、浏览器扩展、移动端等继承入口的边界。
- “网页、API 与 CLI 权限一致”在 U16 之后成立，相应说明 manager 已被禁止。
- 第 5 步完成后（U29），这几处再更新为新实现所能证明的说法。

**Test expectation:** none -- 文档；由文档路径检查覆盖。

**Verification:** README 中引用的文件与锚点都存在；五处说法逐条对照代码核对。

### U18. MIT 许可证

**Goal:** 别人可以合法地使用、修改与分发本项目自有的代码。

**Requirements:** R11。

**Dependencies:** U17。

**Files:**
- Create: `LICENSE`
- Modify: `README.md`（许可与参与贡献两节、许可徽章）

**Approach:** 按 KTD25。许可证覆盖仓库中除 `upstream/anything-llm/` 以外的本项目自有内容；`upstream/anything-llm/LICENSE` 保持不变；README 写明两者的关系，参与贡献一节去掉“提交前先确认授权方式”的过渡说法，改为“提交即同意以 MIT 许可发布”。

**Test expectation:** none -- 许可文件与文档。

**Verification:** 文件存在且为标准 MIT 文本；README 的许可说明与文件一致。

### U19. 运行脚本支持 Linux 与 CI 模式

**Goal:** 同一套脚本既能在 macOS 加 Colima 上运行，也能在 Linux 宿主与 CI 上运行。

**Requirements:** R12 的前提。

**Dependencies:** U8、U11。

**Files:**
- Modify: `env/bin/_ckb_env.sh`
- Modify: `env/bin/vm-up`、`env/bin/vm-down`、`env/bin/verify-isolation`（只在 Colima 模式下运行）
- Modify: `env/bin/app-up`、`env/bin/app-reset`、`env/bin/e2e`、`env/bin/dx`
- Modify: `env/compose.app.yml`、`env/compose.yml`（uid 与 gid 取变量）
- Modify: `docs/startup.md`（Linux 一节）

**Approach:** 按 KTD23。Colima 模式的行为保持不变；Docker 模式下由调用者负责 Docker 环境，脚本只检查 `docker compose` 可用。宿主上访问 `127.0.0.1:13001` 的地方保留，因为 CI 的端口映射相同。

**Test scenarios:**
- Colima 模式：`env/bin/e2e` 全部通过（回归）。
- Docker 模式：在 CI 的 Linux 运行器上完成构建、播种与端到端测试（由 U20 验证）。
- `CKB_RUNTIME` 取值非法：脚本以明确的错误退出。

**Verification:** 本地回归通过；CI 上的端到端作业通过（U20）。

### U20. GitHub Actions 持续集成

**Goal:** 每次推送都在 Linux 上自动验证 lint、单元测试、补丁、评测框架与端到端测试，README 显示状态。

**Requirements:** R12。

**Dependencies:** U19。

**Files:**
- Create: `.github/workflows/ci.yml`
- Create: `.github/dependabot.yml`（只更新 GitHub Actions 的版本）
- Create: `scripts/ci/unit.sh`、`scripts/ci/e2e.sh`、`scripts/ci/patches.sh`
- Modify: `README.md`（CI 徽章）
- Modify: `docs/testing.md`（CI 一节）

**Approach:**
- 按 KTD23。作业：lint（server、collector、frontend 的 eslint 检查，`translations:verify`，`scripts/lint-shell.sh`）、单元测试（Node 24，yarn 缓存）、补丁检查（0001 哈希；all.patch 能在固定的上游提交上应用且与工作树一致）、评测 mock 运行（U21 加入）、端到端测试（构建镜像、启动应用栈、播种、端到端、重启恢复、租约冲突、恢复演练，失败时上传应用日志）。
- 只改文档时不触发端到端作业。第三方 action 按提交哈希固定；`permissions: contents: read`；同一分支的新推送取消旧的运行。
- 为运行 CI 推送功能分支（用户已授权 CI）。

**Execution note:** 首次运行即验证 amd64 上的镜像构建；失败时先修构建。

**Test expectation:** CI 本身即验证；工作流文件在推送后由 GitHub 解析，作业全部通过。

**Verification:** 功能分支上所有作业通过；运行编号写入验收报告。

### U21. 评测框架、中文评测集与 mock 模式

**Goal:** 有一套可重复运行的评测，能在 mock 模型上检查评测流程本身，在真实模型上测量质量。

**Requirements:** R13、R15。

**Dependencies:** U20。

**Files:**
- Create: `eval/datasets/v1/corpus/`（中文语料源文本）
- Create: `eval/datasets/v1/questions.jsonl`
- Create: `eval/lib/ingest.mjs`、`eval/lib/retrieval.mjs`、`eval/lib/answers.mjs`、`eval/lib/metrics.mjs`、`eval/lib/report.mjs`
- Create: `eval/run.mjs`
- Create: `eval/thresholds/mock__v1.json`
- Create: `env/bin/eval`
- Modify: `upstream/anything-llm/server/endpoints/api/workspace/index.js`（vector-search 新字段）
- Modify: `upstream/anything-llm/server/swagger/openapi.json`（重新生成）
- Modify: `demo/make-docs.py` 或新建 `eval/lib/make-pdfs.py`（中文 PDF 生成）
- Modify: `.github/workflows/ci.yml`（评测 mock 作业）
- Test: `eval/lib/metrics.test.mjs`
- Test: `upstream/anything-llm/server/__tests__/endpoints/api/vectorSearch.fields.test.js`

**Approach:**
- 按 KTD21。语料源文本入库，PDF 在运行时由 devbox 生成，保证可重现；每份文档带唯一标题与暗号。
- 一次运行：建评测专用的部门、用户与 key（名称带运行 ID）；上传并等待所有任务成功且文档数符合预期；逐题检索；回答题调用 `/v1` 对话；汇总指标；与阈值比较；写出报告目录（语料版本哈希、配置、每题结果、任务状态、模型信息、关联 ID）。
- 失败时保留现场与报告，不清理；`env/bin/eval` 不调用 app-reset。
- 4xx 与“未命中”分开计数；模型调用失败单独计数，不算答错。
- mock 模式的阈值只要求跨部门泄露为 0、全部题目执行完毕。

**Test scenarios:**
- Recall@k 与 MRR 的计算：给定排序与标准答案，结果与手算一致；没有命中时 MRR 为 0。
- 引用命中、关键事实覆盖、拒答正确率、泄露计数的计算各有用例。
- 入库任务有一个 failed：整次运行以 2 退出，报告注明“入库失败”。
- 某个指标低于阈值：以 1 退出；泄露大于 0 时无论其他指标都以 1 退出。
- vector-search 的结果含 `docId`、`page`、`chunkStart`、`chunkEnd`，原有字段不变。
- mock 模式在 CI 上运行通过。

**Verification:** 单元测试与 CI 评测作业通过；报告结构完整。

### U22. 真实模型评测环境与首次评测报告

**Goal:** 第一次在真实的多语言嵌入模型与本地小模型上测量检索与回答质量，结果入库。

**Requirements:** R14、R15。

**Dependencies:** U21。

**Files:**
- Create: `env/compose.eval.yml`（llama.cpp 服务端按摘要固定；评测存储卷；嵌入与模型的环境覆盖）
- Create: `scripts/fetch-eval-models.sh`（下载模型文件并校验哈希）
- Modify: `env/bin/eval`（real 模式的编排）
- Create: `eval/thresholds/e5-small__qwen2.5-1.5b-q4km__v1.json`
- Create: `docs/validation/eval-report.md`

**Approach:**
- 按 KTD21。real 模式依次：停止演示栈；启动评测栈（独立存储卷、原生嵌入引擎、generic-openai 指向 llama.cpp）；运行评测；保存报告；停止评测栈；恢复演示栈。
- 运行前用 `free -m` 确认内存余量；不够时停掉评测不需要的 mock 服务，仍不够则换 0.5B 模型并在报告中注明。
- 报告：模型名称与文件哈希、llama.cpp 镜像摘要、硬件、语料版本、每项指标、耗时、失败样例分析、局限（单次运行、合成语料、小模型）。
- 阈值文件以本次结果为基线、减去容差。

**Test scenarios:**
- 模型文件的哈希与记录不一致：下载脚本删除该文件并以非零码退出，评测不启动。
- 运行前可用内存低于所需：`env/bin/eval --real` 给出明确提示并退出 2，不启动评测栈。
- 评测中途失败（例如模型服务被停掉）：退出 2，报告与现场保留，演示栈被恢复运行。
- 正常运行：以 0 退出，评测栈停止，演示栈恢复且其数据未被改动（演示部门的文档数与运行前一致）。

**Verification:** 一次完整运行以 0 退出；跨部门泄露为 0；报告与阈值文件入库。

### U23. 上游 PR 的英文说明与待提交分支

**Goal:** 补丁 0001 可以随时以英文 PR 的形式提交给上游。

**Requirements:** R16。

**Dependencies:** U20。

**Files:**
- Create: `docs/contributions/upstream-pr-user-scoped-api-keys.en.md`
- Create: `scripts/prepare-upstream-pr.sh`
- Modify: `docs/contributions.md`（状态）

**Approach:** 按 KTD24。脚本在临时目录克隆上游固定提交，应用补丁 0001，运行上游测试，用调用者提供的提交身份创建本地提交；不推送、不建 PR。英文说明基于中文说明翻译，并对照上游的贡献规范与 PR 模板。公开提交前停下请用户确认身份。

**Test scenarios:**
- 在当前固定的上游提交上运行：补丁 0001 干净应用，上游测试通过，生成一个本地提交，没有推送。
- 未提供提交身份：脚本拒绝创建提交并说明需要的参数。
- 补丁 0001 的哈希与记录不一致：脚本停止，提示补丁被改动。

**Verification:** 脚本运行成功；英文说明与补丁内容一致。

### U24. 跟进上游的流程、脚本与定期漂移检查

**Goal:** 上游发布新版本时，能在几分钟内知道补丁是否还能应用、冲突在哪里。

**Requirements:** R17。

**Dependencies:** U20。

**Files:**
- Create: `docs/operations/upstream-sync.md`
- Create: `scripts/upstream-sync.sh`
- Create: `.github/workflows/upstream-drift.yml`
- Modify: `upstream/UPSTREAM.md`（指向流程文档）

**Approach:** 按 KTD24。流程文档写明：何时跟进、如何在临时工作区试应用、冲突的处理顺序（优先保留本项目的安全语义）、全量验证、更新固定提交与基线标签。

**Test scenarios:**
- 对当前固定的上游提交运行：干净应用，无冲突。
- 人为制造一个冲突（在临时副本中改动上游的某一行）：脚本列出冲突文件并以非零码退出，当前工作树不受影响。

**Verification:** 脚本两种场景的结果符合预期；漂移检查工作流可手动触发并成功。

### U25. 启动时的全站路由访问清单检查

**Goal:** 新增路由忘了鉴权时，服务无法启动，CI 也无法通过。

**Requirements:** R18。

**Dependencies:** U11、U13。

**Files:**
- Create: `upstream/anything-llm/server/utils/security/routeInventory.js`
- Create: `upstream/anything-llm/server/utils/security/publicRoutes.js`
- Modify: `upstream/anything-llm/server/index.js`
- Modify: `upstream/anything-llm/server/__tests__/endpoints/api/routeAccessInventory.test.js`（改用共享的公开名单）
- Test: `upstream/anything-llm/server/__tests__/utils/security/routeInventory.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/security/fullRouteInventory.test.js`

**Approach:**
- 按 KTD13 实现。先写一个枚举脚本确认 Express 4.22 的路由栈结构、express-ws 路由与生产模式静态资源在栈中的形态，再实现检查。
- 全站测试用假 router 依次调用 `server/index.js` 中的全部注册函数，并有一条守卫断言测试里的注册函数清单与 `server/index.js` 一致。
- 公开名单每项写明理由与实际鉴权位置（例如 `/api/ready` 只返回布尔值、Agent WebSocket 在握手时校验、`/api/embed` 由嵌入配置与来源白名单控制）。

**Test scenarios:**
- Covers AE6. 合成的应用中加一条没有鉴权中间件、也不在名单里的路由：生产模式下检查返回该路由并触发以 78 退出；开发模式只告警。
- 名单里有但应用里已不存在的路由：检查报告“名单过期”，避免名单与代码漂移。
- WebSocket 路由与静态资源路由被正确识别为名单项。
- 检查器本身抛异常：视为失败，不静默通过。
- 全站测试：当前全部路由都被识别为已声明或在名单内。
- 端到端：应用在生产模式下启动成功即证明真实路由表通过检查。

**Verification:** 新测试通过；e2e 全部通过。

### U26. 工具调用先记后执行、状态机与崩溃对账

**Goal:** 每一次工具调用在对外发出之前就有记录；记录写不进去就不执行；崩溃不会留下“永远进行中”的记录。

**Requirements:** R19；附录 A：tools-2、tools-4、tools-5、tools-9、tools-11、migrations-8 的调用记录部分。

**Dependencies:** U6、U9、U11。

**Files:**
- Modify: `upstream/anything-llm/server/utils/MCP/toolCall.js`
- Modify: `upstream/anything-llm/server/models/toolCallLog.js`
- Modify: `upstream/anything-llm/server/prisma/schema.prisma`
- Create: `upstream/anything-llm/server/prisma/migrations/<时间戳>_tool_call_log_lifecycle/migration.sql`
- Create: `upstream/anything-llm/server/utils/boot/reconcileToolCalls.js`
- Modify: `upstream/anything-llm/server/utils/boot/runBootTasks.js`
- Modify: `upstream/anything-llm/server/utils/agents/aibitat/plugins/websocket.js`（MCP 审批不可编辑；中止单列）
- Modify: `upstream/anything-llm/server/endpoints/toolCallLogs.js`、`upstream/anything-llm/server/endpoints/api/` 下调用记录的文件（状态集合、分页上限）
- Modify: `upstream/anything-llm/frontend/src/pages/ToolCallLogs/index.jsx`、`ToolCallStatus/index.jsx`、`ToolApprovalRequest/index.jsx` 与 locales
- Modify: `upstream/anything-llm/server/swagger/openapi.json`（重新生成）
- Test: `upstream/anything-llm/server/__tests__/utils/MCP/approvalAudit.test.js`
- Test: `upstream/anything-llm/server/__tests__/models/toolCallLog.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/boot/reconcileToolCalls.test.js`
- Test: `tests/e2e/61-mcp-approval-audit.test.mjs`
- Create: `tests/e2e/tool-call-crash.sh`

**Approach:**
- 按 KTD10 实现。迁移新增 `updatedAt`、`requestId`、`argsSha256` 列与 `status` 索引。
- `record` 拆成“开始”（失败即抛错，供调用方不执行）与“推进”（条件更新；失败重试一次后记日志与指标）。
- 保留期：`TOOL_CALL_LOG_RETENTION_DAYS` 未设置时不清理；分页参数设上限。
- 超时（`timeout`）在文档与界面中写明“结果未知”。

**Execution note:** 先写“开始记录失败时 mock MCP 的调用计数为 0”的失败测试，再改实现。

**Test scenarios:**
- Covers AE2. 开始记录的写入抛错（jest 中让模型层写入失败；端到端测试无法在不加测试后门的前提下让数据库写失败，因此 AE2 在 jest 的集成层验证）：只读工具与写工具都不执行，mock MCP 的调用计数为 0，返回“审计不可用”，指标增加。
- 写工具获批：记录依次为 started、awaiting_approval、executing、succeeded；`argsSha256` 与发出的参数一致。
- 审批等待中管理员把用户移出部门：批准后复核失败，记为 denied 且 `approved` 为真，mock MCP 没有收到请求。
- 会话在审批中被中止：记为 aborted，而不是 approval_rejected。
- 超时回调与用户点击同时发生：只有一个状态迁移生效。
- 对账：库中有 started、awaiting_approval、executing 各一条遗留记录，启动后依次为 interrupted、interrupted、outcome_unknown；终态记录不变。
- Covers AE3. 端到端：mock MCP 延迟响应时杀掉应用容器，重启后该记录为 outcome_unknown，不会被重试。
- `/v1/tool-call-logs` 与网页的 `statuses` 字段一致并包含新状态。

**Verification:** 新旧测试通过；`tests/e2e/tool-call-crash.sh` 通过。

### U27. 模型白名单覆盖全部对话路径

**Goal:** 部门的模型白名单对每一条对话路径都生效，员工的选择不再被静默忽略。

**Requirements:** R20；附录 A：models-2、models-6、models-11。

**Dependencies:** U5。

**Files:**
- Modify: `upstream/anything-llm/server/utils/helpers/modelSelection.js`
- Modify: `upstream/anything-llm/server/utils/agents/index.js`
- Modify: `upstream/anything-llm/server/utils/agents/ephemeral.js`
- Modify: `upstream/anything-llm/server/utils/chats/stream.js`
- Modify: `upstream/anything-llm/server/utils/chats/apiChatHandler.js`
- Modify: `upstream/anything-llm/server/utils/chats/embed.js`
- Modify: `upstream/anything-llm/server/utils/chats/openaiCompatible.js`
- Modify: `upstream/anything-llm/server/endpoints/workspaces.js`、`upstream/anything-llm/server/endpoints/api/workspace/index.js`（保存时校验 Agent 模型）
- Modify: `upstream/anything-llm/server/models/workspace.js`
- Test: `upstream/anything-llm/server/__tests__/utils/helpers/modelSelection.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/agents/modelAllowlist.test.js`
- Test: `tests/e2e/50-models.test.mjs`

**Approach:** 按 KTD11 实现。`anythingllm-router` 作为提供方时，能约束路由结果就约束，不能约束就在白名单非空时拒绝该提供方（Deferred to Implementation）。AE5 的测试数据通过管理员修改系统默认模型构造，测试结束后恢复原值，避免影响其他测试。

**Test scenarios:**
- Covers AE5. 系统默认模型被改到名单之外：不带模型参数的网页对话、`/v1` 对话、线程对话、OpenAI 兼容接口都返回 403 与允许列表。
- automatic 模式下员工选了允许的模型 B 并触发 Agent：mock 模型记录到的请求使用模型 B。
- 员工没有选择、Agent 的模型不在名单内：Agent 拒绝启动并说明原因，不调用模型。
- 嵌入组件请求覆盖为名单外的模型：被拒绝。
- 保存工作区设置时 Agent 模型不在名单内：返回 400。
- 白名单为空时（未设置）：行为与上游一致。

**Verification:** 新旧测试通过；e2e 50 通过。

### U28. API key 过期、软吊销、轮换与自查

**Goal:** API key 有完整的生命周期：会过期、能轮换、吊销后留痕，员工与管理员在网页与 `/v1` 都能看到状态。

**Requirements:** R21。

**Dependencies:** U3、U13。

**Files:**
- Modify: `upstream/anything-llm/server/prisma/schema.prisma`
- Create: `upstream/anything-llm/server/prisma/migrations/<时间戳>_api_key_lifecycle/migration.sql`
- Modify: `upstream/anything-llm/server/models/apiKeys.js`
- Modify: `upstream/anything-llm/server/utils/middleware/validApiKey.js`
- Modify: `upstream/anything-llm/server/endpoints/userApiKeys.js`
- Modify: `upstream/anything-llm/server/endpoints/admin.js`
- Create: `upstream/anything-llm/server/endpoints/api/auth/key.js`
- Create: `upstream/anything-llm/server/endpoints/api/admin/apiKeys.js`
- Modify: `upstream/anything-llm/server/endpoints/api/index.js`
- Modify: `upstream/anything-llm/server/__tests__/endpoints/api/routeAccessInventory.test.js`（新路由的访问级别）
- Modify: `upstream/anything-llm/server/swagger/openapi.json`（重新生成）
- Modify: `upstream/anything-llm/frontend/src/pages/GeneralSettings/ApiKeys/`、`upstream/anything-llm/frontend/src/components/UserMenu/AccountModal/index.jsx`、`upstream/anything-llm/frontend/src/models/apiKeys.js`、`upstream/anything-llm/frontend/src/models/admin.js` 与 locales
- Test: `upstream/anything-llm/server/__tests__/models/apiKeys.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/middleware/validApiKey.lifecycle.test.js`
- Test: `upstream/anything-llm/server/__tests__/endpoints/userApiKeys.rotate.test.js`
- Create: `tests/e2e/13-api-key-lifecycle.test.mjs`

**Approach:** 按 KTD12 实现。轮换宽限用分钟配置（`API_KEY_ROTATION_GRACE_MINUTES`，默认 1440）。创建接口不接受过去的到期时间，所以端到端测试通过“宽限为 0 的轮换”得到一把已过期的旧 key；宽限期内旧 key 仍可用这一点由 jest 用可控时钟验证。

**Test scenarios:**
- Covers AE4. 到期时间已过的 key：`/v1` 与命令行返回 401，`code` 为 `api_key_expired`。
- 吊销后的 key：返回 401，`code` 为 `api_key_revoked`；从未存在的 key 仍返回 403。
- 用已过期或已吊销的 key 循环请求 31 次：不计入未知 key 的限流（KTD17），之后同一来源的有效 key 仍可用。U13 实施时吊销还是物理删除，吊销后的 key 与未知 key 无法区分，这一场景移到这里随软吊销一起验证；U13 只验证了返回 401 的 key（所属用户被停用）不计入。
- 创建时 `expiresInDays` 超过上限：返回 400；不过期的 key 在 `API_KEY_ALLOW_NO_EXPIRY` 未开启时不能创建。
- 轮换：新 key 立即可用；旧 key 的到期时间为“原到期时间与现在加宽限”中较早的一个；选择立即作废时旧 key 马上返回 401。
- 两个轮换请求并发：只产生一把新 key，另一个返回 409。
- 用 key 本身调用轮换或创建：不存在这样的路由，请求被拒绝。
- `GET /v1/auth/key` 返回的到期时间与网页列表一致，不含密钥。
- 管理员经 `/v1` 按用户列出 key 并吊销：被吊销的 key 下一次请求返回 401，事件日志含操作者。
- 存量 key（`expiresAt` 为空）继续可用，网页显示“不过期（旧 key）”。

**Verification:** 新旧测试通过；路由清单测试通过；e2e 12、13、20、21 通过。

### U29. v0.2.0 文档、补丁、全量验证、审查与发布

**Goal:** v0.2.0 的全部改动经过完整验证与独立审查后发布，README 与文档描述的是发布时的真实状态。

**Requirements:** R3、R10 的收尾，以及 R1–R21 的验收。

**Dependencies:** U2–U28。

**Files:**
- Modify: `README.md`（第 5 步之后的说法、数字、CI 徽章、评测摘要、版本徽章）
- Modify: `docs/architecture/architecture.md`、`docs/architecture/threat-model.md`、`docs/architecture/consistency-policy.md`、`docs/testing.md`、`docs/contributions.md`、`docs/demo.md`、`docs/validation/acceptance-report.md`
- Modify: `CHANGELOG.md`
- Modify: `patches/all.patch`

**Approach:**
- 导出 all.patch；`scripts/verify-patches.sh` 验证 0001 的哈希不变、all.patch 在纯净上游上应用并与工作树一致。
- 全量验证：jest、e2e、重启恢复、租约冲突、恢复演练、工具调用崩溃、评测 mock 与 real（代码在 U22 之后有改动则重跑 real）、CI 全部作业。
- 文档补充：值班手册加入审计写入失败、路由清单启动失败（退出码 78）等告警；威胁模型加入先记后执行与路由清单两项控制。
- 审查：多视角代码审查（正确性、可靠性、安全、测试、可维护性、前端竞态）与对抗审查，修复确认的问题后重新验证。
- 收尾：验证记录、诚实收尾校验、运行记录写入。
- 发布：合入 `main`，推送 `main` 与 `v0.1.1`、`v0.2.0` 标签，在 GitHub 上创建两个发布。

**Test expectation:** none -- 收尾单元；验证内容见 Verification Contract。

**Verification:** Definition of Done 中 v0.2.0 的各项全部满足。

### U30. 企业登录（OIDC）与 mock 身份提供方

**Goal:** 企业可以用自己的身份系统登录，用户组决定部门成员关系与管理员身份。

**Requirements:** R22。

**Dependencies:** U29。

**Files:**
- Create: `services/mock-oidc/server.mjs`、`services/mock-oidc/package.json`、`services/mock-oidc/Dockerfile`
- Modify: `env/compose.app.yml`（mock-oidc 服务与 e2e 用的 OIDC 配置）
- Modify: `upstream/anything-llm/server/prisma/schema.prisma`
- Create: `upstream/anything-llm/server/prisma/migrations/<时间戳>_oidc_identities/migration.sql`
- Create: `upstream/anything-llm/server/utils/auth/oidc/client.js`、`upstream/anything-llm/server/utils/auth/oidc/stateStore.js`、`upstream/anything-llm/server/utils/auth/oidc/provisioning.js`、`upstream/anything-llm/server/utils/auth/oidc/membershipSync.js`
- Create: `upstream/anything-llm/server/endpoints/oidc.js`（含用临时令牌换取会话的端点，按 `OIDC_SESSION_TTL_HOURS` 签发 JWT）
- Modify: `upstream/anything-llm/server/index.js`
- Modify: `upstream/anything-llm/server/endpoints/system.js`（`/setup-complete` 暴露是否启用；OIDC 账号不能走口令登录与恢复）
- Modify: `upstream/anything-llm/server/utils/security/publicRoutes.js`、`upstream/anything-llm/server/utils/security/rateLimits.js`
- Modify: `upstream/anything-llm/server/package.json`、`upstream/anything-llm/server/yarn.lock`
- Modify: `upstream/anything-llm/frontend/src/components/Modals/Password/MultiUserAuth.jsx`
- Create: `upstream/anything-llm/frontend/src/pages/Login/SSO/oidc.jsx`
- Modify: `upstream/anything-llm/frontend/src/main.jsx`、`upstream/anything-llm/frontend/src/models/system.js` 与 locales
- Test: `upstream/anything-llm/server/__tests__/utils/auth/oidc/stateStore.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/auth/oidc/provisioning.test.js`
- Test: `upstream/anything-llm/server/__tests__/utils/auth/oidc/membershipSync.test.js`
- Create: `tests/e2e/70-oidc.test.mjs`

**Approach:** 按 KTD20 实现。端到端测试手动跟随重定向完成登录，不需要浏览器；mock 身份提供方用 `login_hint` 选择测试用户。

**Test scenarios:**
- Covers AE9. “研发”组用户首次登录：建号并成为研发部门成员；移出该组后再次登录，不再是研发部门成员；管理员手工加给他的财务部门成员关系保留。
- 管理员组用户登录后为管理员；任何映射都不会产生 manager。
- 同一用户并发首次登录：只建出一个账号。
- IdP 里的用户名与本地管理员相同：建出带后缀的新账号，不接管本地管理员。
- state 不匹配、重复使用、过期：登录失败；ID token 签名错误、aud 错误、过期、nonce 不匹配：登录失败（mock 身份提供方故障注入）。
- OIDC 账号用口令登录或口令恢复：被拒绝。
- 用户组映射到不存在的部门：忽略并告警，登录成功。
- `OIDC_ENABLED=false`：登录页不显示按钮，OIDC 路由返回 404。
- 回调请求没有绑定 cookie，或带着另一次登录的 cookie：按 state 无效处理并删除该 state。
- 换取到的会话 JWT 的过期时间等于配置的小时数。
- 同一来源超过登录发起的配额：返回 429，已有的 state 仍可完成回调；state 表满时新的登录发起返回 503。
- 设置了 `OIDC_ALLOWED_GROUPS` 时，不在这些组里的用户登录被拒绝，且不建号。
- 管理员停用 OIDC 账号：已有会话与 key 在下一次请求时失效。

**Verification:** 新测试通过；e2e 全部通过；路由清单检查通过。

### U31. 混合检索与评测对比

**Goal:** 中文检索可以开启“全文加向量”的混合模式，且是否值得开启有评测数据支持。

**Requirements:** R23。

**Dependencies:** U22、U29。

**Files:**
- Modify: `upstream/anything-llm/server/utils/vectorDbProviders/lance/index.js`
- Modify: `upstream/anything-llm/server/models/workspace.js`（`vectorSearchMode` 取值）
- Modify: 生成 chunk 文本的位置（在实现时定位，写入不含元数据头的 `search_text`）
- Modify: `upstream/anything-llm/frontend/src/pages/WorkspaceSettings/` 下的检索方式选项与 locales
- Modify: `eval/thresholds/`、`docs/validation/eval-report.md`
- Test: `upstream/anything-llm/server/__tests__/utils/vectorDbProviders/lance/hybrid.test.js`
- Test: `tests/e2e/32-source-locations.test.mjs`（混合模式下的引用与删除）

**Approach:**
- 按 KTD22 实现。先做小实验确认 LanceDB 0.30.0 的全文索引在中文上的 n-gram 参数、无索引时的查询行为、新写入行是否需要 `optimize()`。
- 评测对比：同一语料在向量与混合两种模式下各跑一次，指标写入报告，据此决定演示环境的默认值。

**Test scenarios:**
- 混合模式：只有关键词能命中、向量相似度低的文档能被召回。
- 已删除文档：混合模式下全文一路也不返回它。
- 跨部门：混合模式只检索本部门的表。
- 旧表补列后只有部分行有 `search_text`：自动降级为纯向量，降级计数增加，不报错；全部行都有且存在全文索引时使用混合检索。
- 工作区设置接受 `hybrid`，拒绝未知取值。

**Verification:** 新测试通过；评测对比完成并写入报告；e2e 通过。

### U32. 英文 README

**Goal:** 不读中文的读者也能理解项目。

**Requirements:** R24。

**Dependencies:** U29。

**Files:**
- Create: `README.en.md`
- Modify: `README.md`（语言切换）
- Create: `scripts/check-readme-parity.py`（两份 README 的章节结构与链接目标一致）

**Approach:** 结构与中文 README 一一对应，数字与链接一致；两份 README 顶部互相链接。

**Test expectation:** none -- 文档；由结构一致性检查与链接检查覆盖。

**Verification:** 结构一致性检查通过；GitHub 渲染后锚点有效。

### U33. v0.3.0 文档、补丁、全量验证、审查与发布

**Goal:** v0.3.0 经过与 v0.2.0 相同的验证与审查后发布。

**Requirements:** R22–R24 的验收。

**Dependencies:** U30–U32。

**Files:**
- Modify: `README.md`、`README.en.md`、相关文档、`CHANGELOG.md`、`patches/all.patch`

**Approach:** 同 U29：导出与验证补丁、全量验证（含 OIDC 端到端与混合检索评测）、多视角与对抗审查、收尾记录、合入 `main`、推送 `v0.3.0` 标签与 GitHub 发布。最终报告列出需要用户决定的事项（上游 PR 的提交身份等）。

**Test expectation:** none -- 收尾单元。

**Verification:** Definition of Done 中 v0.3.0 的各项全部满足。

---

## Verification Contract

所有命令都在 ckb 隔离环境内运行；`env/bin/dx` 与命令行调用末尾加 `< /dev/null`。

| 检查 | 命令 | 何时运行 | 证明什么 | 不能证明什么 |
|---|---|---|---|---|
| 单元与集成测试 | `env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest --maxWorkers=2'` | 每个服务端单元后定向运行；每个阶段末与版本收尾全量运行 | 业务逻辑、权限判断、状态机、计算函数 | jest 里的 prisma 是内存替身，证明不了真实 SQLite 的锁与并发语义 |
| 端到端测试 | `env/bin/e2e` | 每个阶段末、版本收尾 | 真实应用栈上三个入口的权限、索引、引用、模型、工具行为 | 全程 mock 模型，证明不了回答质量 |
| 重启恢复 | `tests/e2e/restart-recovery.sh` | U4、U11 后与版本收尾 | 索引任务在重启后恢复且无重复 | 只覆盖 `docker stop` 与 `restart`，不覆盖断电 |
| 租约冲突 | `tests/e2e/lease-conflict.sh` | U11 后与版本收尾 | 第二个实例拒绝接管 | 只在同一主机上验证 |
| 恢复演练 | `tests/e2e/backup-restore.sh` | U12、U14 后与版本收尾 | 备份可恢复、密钥不一致被拦下、凭证可解密 | 不覆盖跨版本恢复 |
| 工具调用崩溃 | `tests/e2e/tool-call-crash.sh` | U26 后与版本收尾 | 崩溃后进行中的调用被对账 | 不覆盖 MCP 服务端自身的幂等 |
| 评测（mock） | `env/bin/eval --mock` | U21 后、每次 CI | 评测流程、指标计算、泄露为 0 | mock 模型不能证明质量 |
| 评测（真实模型） | `env/bin/eval --real` | U22、U31，以及 U22 之后检索或对话代码有改动时 | 真实嵌入与小模型上的检索与回答质量 | 单次运行、合成语料、1.5B 模型，结论不能外推到大模型 |
| 静态检查 | `env/bin/dx bash -lc 'cd upstream/anything-llm && yarn lint:ci && yarn translations:verify'` 与 `env/bin/dx scripts/lint-shell.sh` | 每次提交前 | 代码风格、翻译结构、脚本健壮性 | 不检查逻辑 |
| 补丁 | `env/bin/dx scripts/export-patches.sh all` 后 `env/bin/dx scripts/verify-patches.sh` | 版本收尾，以及任何改动上游文件的单元之后 | 0001 的哈希不变；all.patch 在纯净上游上应用并与工作树一致 | 不证明能应用到上游的新版本（由 U24 检查） |
| 依赖 | `env/bin/dx bash -lc 'cd upstream/anything-llm/server && npm ls --all >/dev/null'` | U10、U13、U30 引入依赖后 | 没有 peer 依赖冲突 | 不检查漏洞 |
| 文档路径 | `env/bin/dx python3 scripts/check-doc-paths.py`（U29 把上一版本收尾时的检查脚本纳入仓库） | 版本收尾 | 文档引用的路径、锚点、命令都存在 | 不检查文字是否准确 |
| 上游漂移 | `env/bin/dx scripts/upstream-sync.sh <上游提交>` | U24 后；CI 每周 | 全量补丁能否应用到指定的上游提交、冲突在哪里 | 不运行上游新版本的完整测试，只报告应用结果与可选的单元测试 |
| 上游 PR 准备 | `env/bin/dx scripts/prepare-upstream-pr.sh` | U23 | 补丁 0001 在上游固定提交上应用并通过上游测试 | 不代表上游会接受 |
| README 结构一致 | `env/bin/dx python3 scripts/check-readme-parity.py` | U32、U33 | 中英文 README 的章节与链接目标一致 | 不检查翻译质量 |
| CI | 推送后 GitHub Actions 的全部作业 | U20 之后的每次推送 | 在 Linux（amd64）上复现以上自动化检查 | 不运行真实模型评测 |
| 代码审查 | spec-code-review（多视角加对抗审查） | 版本收尾 | 独立视角下的正确性、安全、可靠性问题 | 审查与实现出自同一模型家族，缺少人工审查 |

**信任链与必需证明：**

- Product Contract 的确认状态：`inherited`。需求来自用户本轮的直接指令（先审计再整改、生产四要素、六步，并授权直接执行），具体条目由本计划起草，用户没有逐条审阅。计划、实现与审查出自同一个模型，没有独立的人工批准，报告中如实说明。
- 最大的未证明风险：真实模型下的检索与回答质量、amd64 上的构建、真实 SQLite 上的并发语义（部分唯一索引、租约）。分别由 U22、U20 与端到端测试（真实 SQLite）证明。
- 必需证明意图：每条 AE 都映射到上表中的一项检查；R3 映射到附录 A 中每条 P1 与 P2 的回归测试；R12 映射到一次全部通过的 CI 运行；R14 映射到一份入库的真实模型评测报告。
- 收尾时逐项核对：每个必需证明都有实际结果、明确的“不适用”理由或带负责人与解除条件的延后项；只看到检查全部为绿不足以宣布完成。
- 证据来源分开记录：命令结果由执行方转录（`transcribed`）；CI 运行由 GitHub 提供（`provider-confirmed`）；收尾记录绑定最终提交的工作树指纹（`source-bound`）。

---

## Definition of Done

**全局：**

- 附录 A 中 3 条 P1 与 7 条 P2 已修复，各有回归测试；每条 P3 都按附录 A 处置。
- 冻结的补丁 0001 的内容与哈希不变；all.patch 在纯净上游上应用并与工作树一致。
- 本计划新增的环境变量全部出现在 `env/app.env.example` 与 `docs/operations/deployment.md` 中。
- 放弃的尝试与实验代码已从差异中移除；没有遗留的调试输出、临时开关或被注释掉的代码。
- 新增的界面文案在 zh 与 zh_TW 语言文件中为中文、在 en 中为英文，其余语言写 null；仓库中的文档与提交说明为简体中文；新代码注释为简体中文，只说明不显然的意图。

**v0.2.0（U1–U29）：**

- jest、端到端测试、重启恢复、租约冲突、恢复演练、工具调用崩溃、评测 mock 在本地全部通过；CI 全部作业通过。
- 真实模型评测跑完，跨部门泄露为 0，报告与阈值文件入库。
- README 的说法与第 5 步完成后的实现一致；每个数字都能在仓库里找到出处；CI 徽章有效。
- 值班手册、生产部署说明、威胁模型、架构说明、测试口径、验收报告、贡献记录、CHANGELOG 已更新。
- 多视角审查与对抗审查确认的问题已修复并重新验证。
- 收尾记录完成；合入 `main`；`v0.1.1` 与 `v0.2.0` 标签与 GitHub 发布已推送。

**v0.3.0（U30–U33）：**

- OIDC 端到端测试（含故障注入）通过；混合检索的评测对比写入报告，演示环境的默认值按结果设定。
- 英文 README 与中文 README 结构一致、链接有效。
- 同 v0.2.0 的全量验证、审查与收尾；`v0.3.0` 标签与 GitHub 发布已推送。
- 最终报告列出仍需用户决定的事项（上游 PR 的提交身份等）。

**按单元：** 每个单元的 Verification 一栏满足；涉及行为的单元有对应测试且通过；单元提交只包含该单元的文件。

---

## Appendix

### A. 规范审计的逐条处置

审计覆盖 7 个子系统，86 条发现全部经过独立复核，没有被推翻的。下表按复核后的等级排序；“后续”表示有触发条件的延后项，“不做”的理由见 Implementation Scope Boundaries。

| 编号 | 复核后 | 问题 | 处置 |
|---|---|---|---|
| identity-1 | P1（原 P0） | openai 路由的异步中间件解析请求体无兜底，任意员工一个请求可使进程崩溃 | U2 |
| models-1 | P1（原 P0） | 已认证员工可用 text/plain 请求触发未处理的 promise 拒绝，单实例容器整… | U2（与 identity-1 为同一问题） |
| models-2 | P1 | 默认 automatic 模式下对话被分流到 agent，员工所选模型被静默忽略 | U27 |
| identity-2 | P2（原 P1） | 取多用户模式失败时回落为单用户，/v1 的所有分级同时失效 | U2 |
| identity-3 | P2 | key 已绑定用户，但 /v1 管理类操作的审计记录不带操作者，部分操作无记录 | U3 |
| indexing-1 | P2（原 P1） | 重复添加同一文档路径会产生重复活动文档，移除只删一条 | U4 |
| indexing-8 | P2 | agent 记忆 memory.store 写入的向量会被活动文档过滤永远排除 | U4 |
| tools-1 | P2（原 P1） | MCP 全部 JSON-RPC 报文原样写入容器日志，工具结果未脱敏 | U6 |
| migrations-7 | P2 | 重启恢复把 attempts 减回去，崩溃型任务永远耗不尽重试次数，导致崩溃循环 | U4 |
| frontend-1 | P2（原 P1） | 吊销 API key 不检查结果，失败时行也会从列表消失 | U7 |
| identity-4 | P3（原 P2） | 撤销 key 时数据库失败被吞，管理端仍返回 200 并写“已删除”事件 | U3（U28 改为软吊销） |
| identity-5 | P3（原 P2） | 旧 key 升级失败只打日志，明文继续留库且旧 key 全部失效 | U3、U11 |
| identity-6 | P3（原 P2） | replace-document 在早退与失败路径遗留已上传文件 | U3 |
| identity-7 | P3 | 同一文档并发替换的先查后建不原子 | U4 |
| identity-8 | P3 | update-embeddings 的 adds/deletes 无类型与数量校验 | U4 |
| identity-9 | P3 | 对话列表 limit 无上限，墓碑化与内容接口在事件循环里同步重活 | U3 |
| identity-10 | P3 | key 创建缺少名称长度和数量边界，且失败时外露内部错误并写成功事件 | U3 |
| identity-13 | P3 | 认证失败与被拒请求没有任何记录 | U3（日志）、U10（指标） |
| models-3 | P3（原 P2） | 费用指标的 provider 取工作区默认值，与所选模型错配，可把付费模型记成 0 成本 | U5 |
| models-4 | P3（原 P2） | 审计事件记录默认模型而非实际模型，/v1 聊天事件缺少用户与 key 前缀 | U5 |
| models-5 | P3（原 P2） | 对话链路的模型调用没有显式截止时间，同步聊天不随客户端断开中止 | U5 |
| models-6 | P3 | 默认模型必须在白名单内的约束只在保存时校验 | U27 |
| models-7 | P3 | 白名单原文与全实例 provider 清单实际对所有成员可见，与代码注释不符 | U5 |
| models-8 | P3 | provider 校验用普通对象取值，constructor 等键触发 TypeError… | U5 |
| models-9 | P3 | 自定义线程 slug 冲突返回 200 与原始 Prisma 报错，且全局唯一形成存在性探测 | U3 |
| models-10 | P3 | fillSourceWindow 的 activeDocIds 默认为 null 即不过滤… | U4 |
| models-11 | P3 | 嵌入式对话组件的 allow_model_override 绕过工作区白名单 | U27 |
| models-12 | P3 | 数据库读失败被当作不存在或空历史，调用方无法区分 | U2（权限相关路径）；其余后续 |
| indexing-2 | P3（原 P1） | 崩溃毒丸：重启回收不计入尝试次数，会无限崩溃循环 | U4 |
| indexing-3 | P3（原 P2） | 文档嵌入中途被移除时任务不会停止，并留下含正文的向量缓存 | U4 |
| indexing-4 | P3（原 P2） | 超时只放弃等待而不取消，命名空间锁没有超时 | U4 |
| indexing-5 | P3（原 P2） | update-embeddings 的 adds 与 deletes 没有任何类型、数量、… | U4 |
| indexing-6 | P3（原 P2） | 文档上传无大小上限，保留原件使磁盘占用翻倍，且代码注释与事实不符 | U4 |
| indexing-7 | P3（原 P2） | 移动端接口直接读取聊天记录，绕过已删除文档的墓碑保证 | U4 |
| indexing-9 | P3（原 P2） | 文档库删除先删源文件与原件再改数据库，失败会留下悬空记录 | 不做：上游顺序，失败时返回 500 且重试安全 |
| indexing-10 | P3（原 P2） | purge 对聊天表做全表文本扫描，且优先级最高串行执行，会饿死新文档索引 | 后续：规模优化 |
| indexing-11 | P3（原 P2） | 内容接口与任务列表在请求线程里同步读取并解析整份文档 JSON | 后续：规模优化 |
| indexing-12 | P3 | worker 启动失败变成未处理的拒绝，终止信号时不停 worker | U11 |
| indexing-13 | P3 | 取消路径与 purge 耗尽重试后的残留没有补偿也没有告警 | U4、U10 |
| indexing-14 | P3 | 并发替换：重复判断与入队之间隔着一次文档解析 | U4 |
| tools-2 | P3（原 P2） | 审批等待期间授权与凭证为旧快照，批准后不重检 | U26 |
| tools-3 | P3（原 P2） | 工具停用只在会话加载时生效，调用时不再检查 | U6 |
| tools-4 | P3（原 P2） | 审计只在调用结束后写一条，崩溃或写库失败时写工具无痕 | U26 |
| tools-5 | P3（原 P2） | 写工具超时或断连后结果未知，却记为 timeout 并告诉模型“失败”，无幂等键 | U26 |
| tools-6 | P3（原 P2） | 工具结果无大小上限，预览生成同步全量处理 | U6 |
| tools-7 | P3（原 P2） | 凭证未校验字符集，非法值使请求头构造抛错，错误文本带出原值 | U6 |
| tools-8 | P3（原 P2） | JWT_SECRET、SIG_KEY、SIG_SALT 缺失或仍为占位符时服务照常启动 | U13 |
| tools-9 | P3（原 P2） | 调用记录无保留期，参数键数与分页参数无上限 | U26 |
| tools-10 | P3 | 授权相关配置每次调用现读磁盘，解析失败回落为空，凭证方向不是默认拒绝 | U6 |
| tools-11 | P3 | 会话中止被记为 approval_rejected，审计状态不准确 | U26 |
| tools-12 | P3 | 脱敏有盲区，部分出口绕过脱敏 | U6 |
| tools-13 | P3 | 凭证解密失败被当作未配置，且每次调用同步 scrypt | U14 |
| tools-14 | P3 | 凭证按 server 名绑定，服务删除或改 URL 后凭证遗留 | U6 |
| migrations-1 | P3（原 P2） | 旧明文 key 在 SQLite 文件空闲页中残留，“库中不再有明文”结论只在逻辑层成立 | U3 |
| migrations-2 | P3（原 P2） | RedefineTables 迁移非原子，无自动备份，也没有失败后的恢复手册 | U12 |
| migrations-3 | P3（原 P2） | 备份清单漏掉 SIG_KEY/SIG_SALT，缺失时静默重生成，已存凭证无法解密却仍显示… | U13、U12 |
| migrations-4 | P3（原 P2） | 旧 key 升级整批全有或全无，失败只打日志，之后旧 key 被当成“无效 key” | U3 |
| migrations-5 | P3 | 升级发生在 listen 之后，就绪探针早于升级完成 | U11 |
| migrations-6 | P3（原 P2） | “同一文档只有一个活动任务”缺少数据库约束兜底，写锁技巧未经真实 SQLite 验证 | U4 |
| migrations-8 | P3 | 任务表与调用记录表的终态行没有保留与清理策略 | U4（任务表）、U26（调用记录） |
| migrations-9 | P3 | 升级演练覆盖面不足以支撑文档中的结论 | U12 |
| ops-1 | P3（原 P2） | 优雅关闭链路断裂：SIGTERM 到不了索引 worker，每次停止都被 SIGKILL | U11 |
| ops-2 | P3（原 P2） | compose.app.yml 缺少生产运行约束：无 restart、资源上限、安全加固与… | U11 |
| ops-3 | P3（原 P2） | 单实例 SQLite 与 LanceDB 没有备份与还原脚本，app.env 与存储卷分离… | U12 |
| ops-4 | P3（原 P2） | app-init 不校验占位符替换结果，字面量 __GENERATE__ 可能成为 JWT… | U8 |
| ops-5 | P3（原 P2） | seed 没有目标护栏：可被 CKB_BASE_URL 指向任意实例，改写已有用户口令并解… | U8 |
| ops-6 | P3 | 重启恢复测试的 prepare 失败不清理，verify 的清理链会被中途异常截断 | U8 |
| ops-7 | P3 | mock 服务读取请求体时拼接 Buffer 字符串，无体积上限；mock-mcp 调用记… | U8 |
| ops-8 | P3 | seed、e2e 客户端库、app-up 的外部调用没有显式超时，e2e 没有整体超时 | U8 |
| ops-9 | P3 | app-up 返回到 seed 完成之间，实例处于单用户无口令模式，enable-mult… | U8 |
| ops-10 | P3 | mock 故障注入是进程全局状态，清除时不检查结果，delayMs 不随请求消耗 | U8 |
| ops-11 | P3 | 基础镜像按浮动标签引用，CLI 产物无校验和，bun 经 npm 全局安装无完整性核对 | U11 |
| ops-12 | P3 | devbox 以读写方式挂载整个仓库，上游依赖的安装脚本可读取本地密钥文件 | 不做：本地开发容器，仓库内只有演示密钥 |
| ops-13 | P3 | 补丁导出直接重定向写目标文件；补丁集与源码树的一致性没有机械校验 | U8 |
| ops-14 | P3 | 环境脚本没有互斥，e2e 默认清空应用存储且不提示 | U8 |
| frontend-2 | P3（原 P2） | socket 断开后工具卡片不收敛，待审批卡片点击被静默吞掉 | U7 |
| frontend-3 | P3（原 P2） | 审批响应先标记成功再异步发送，“始终允许”请求夹在中间 | U7 |
| frontend-4 | P3（原 P2） | 配置表单整表自动保存，陈旧快照会静默回滚访问控制 | 不做：上游设置表单统一的后写覆盖语义 |
| frontend-5 | P3（原 P2） | 索引任务首次出现即已完成时不刷新文档列表 | U7 |
| frontend-6 | P3 | 加载失败被渲染成空状态，管理员易误判 | U7 |
| frontend-7 | P3 | 索引任务轮询缺少在途保护、取消与退避 | U7 |
| frontend-8 | P3 | 原件打开/下载无超时与取消，弹窗被拦截时无反馈，整文件进内存 | U7 |
| frontend-9 | P3 | 模型选择器的显示来源与实际发送来源不同 | U7 |
| frontend-10 | P3 | 重复提交守卫不一致 | U7 |
| identity-11 | 无（原 P3） | lastUsedAt 节流是先读后写，突发时重复写库 | 不做：复核结论为无需单列 |
| identity-12 | 无（原 P3） | 启动步骤无保护，且没有优雅关闭 | U11（优雅停止） |

### B. 指标目录

标签只取有限枚举值、路由模板与配置内的模型名；不出现用户 ID、用户名、文档内容或密钥。

| 指标 | 类型 | 标签 | 回答的运维问题 |
|---|---|---|---|
| `ckb_http_requests_total` | counter | `method`、`route`（模板）、`status_class` | 哪些接口在报错 |
| `ckb_http_request_duration_seconds` | histogram | `method`、`route` | 哪些接口变慢 |
| `ckb_authz_denials_total` | counter | `surface`（web、v1、socket、tool）、`reason` | 越权尝试是否激增 |
| `ckb_auth_failures_total` | counter | `kind`（login、api_key）、`reason` | 是否有暴力尝试或大批 key 失效 |
| `ckb_rate_limited_total` | counter | `scope` | 限流是否误伤 |
| `ckb_index_jobs` | gauge | `status` | 索引是否积压 |
| `ckb_index_job_oldest_queued_seconds` | gauge | 无 | 队列是否卡住 |
| `ckb_index_job_attempts_total` | counter | `operation`、`outcome` | 入库失败是否增加 |
| `ckb_index_job_duration_seconds` | histogram | `operation` | 入库是否变慢 |
| `ckb_llm_requests_total` | counter | `provider`、`model`、`outcome` | 模型端点是否故障 |
| `ckb_llm_request_duration_seconds` | histogram | `provider`、`model` | 模型是否变慢 |
| `ckb_llm_tokens_total` | counter | `provider`、`model`、`direction` | 用量与成本趋势 |
| `ckb_retrieval_duration_seconds` | histogram | `mode`（vector、rerank；v0.3.0 起增加 hybrid） | 检索是否变慢 |
| `ckb_retrieval_results` | histogram | `mode` | 检索是否经常为空 |
| `ckb_tool_calls_total` | counter | `server`、`status` | 工具调用是否失败或被拒 |
| `ckb_tool_call_duration_seconds` | histogram | `server` | 工具服务是否变慢 |
| `ckb_tool_audit_write_failures_total` | counter | `phase`（begin、advance） | 审计是否可用 |
| `ckb_lease_held` | gauge | 无 | 本实例是否持有租约 |
| `ckb_ready` | gauge | 无 | 本实例是否就绪 |
| `ckb_unhandled_errors_total` | counter | `kind`（rejection、exception） | 是否出现未处理的异常 |
| `ckb_hybrid_fallback_total` | counter | 无 | 有多少检索因旧表降级为纯向量（U31 引入） |
| `ckb_proxy_misconfig` | gauge | 无 | 是否处于代理之后却没有设置 `TRUST_PROXY` |
| Node 进程默认指标 | 多种 | 默认 | 内存、事件循环延迟、GC |
