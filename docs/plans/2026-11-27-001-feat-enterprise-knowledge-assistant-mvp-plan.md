---
title: 企业内部多模型知识助手 MVP - Plan
type: feat
date: 2026-11-27
status: completed
artifact_contract: spec-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: spec-plan-bootstrap
execution: code
deepened: 2026-11-27
---

# 企业内部多模型知识助手 MVP - Plan

## Goal Capsule

- **目标：** 两个部门的员工使用同一个账号，无论通过网页还是官方 CLI，都只能检索、引用、预览和下载本部门的文档。员工可以从被允许的模型中选一个提问，得到流式回答，回答里的引用能定位到原文页码。员工按授权、用自己的凭证调用只读工具，每次调用都能查到记录。管理员导入 PDF/TXT 并指定部门可见范围后，能看到持久化的后台索引进度，并能处理失败、更新和删除。
- **推荐做法：** 在固定版本的 AnythingLLM（`b0144700`，见 ADR-0001）上扩展，不重写。具体分三块：
  - 部门映射为工作区，继续沿用上游"按工作区 namespace 检索"带来的检索前隔离。
  - 把"开发者 API Key 绑定用户 + `/v1` 全路由访问分级"做成一个可提交上游的完整增量，这样官方 CLI 不改代码就获得与 Web 相同的身份和权限。
  - 索引任务、删除一致性、原文与页码、模型白名单、MCP 凭证与审计，都以扩展上游的方式补齐。
  - 全部构建、运行、测试都在 ckb 隔离 VM 内完成。
- **变化与不变：**
  - 不变：Web 端的成员校验和 namespace 隔离保持原样，直接复用。
  - `/v1`：从"任意有效 key 即全实例权限"变为"key 代表其绑定的用户"。
  - 嵌入：从请求内同步执行改为后台任务。
  - 引用：新增 docId、页码和"已删除"墓碑。
  - MCP 工具：从"所有人可用、无凭证、无记录"变为按部门授权、按用户注入凭证、非只读工具需确认、每次调用都审计。
- **权威顺序：** 用户原始需求（即本文 Product Contract）> ADR-0001 > 本 Planning Contract > 上游源码现状。
- **评审重点：**
  - KTD4：key 绑定用户，以及旧 key 失效的策略。
  - KTD7：删除与更新的一致性策略。
  - KTD10：MCP 的授权粒度、凭证注入方式和写操作确认。
  - KTD9：两个模型端点由两个 provider 分别实现。
- **验收重点：**
  - 端到端权限矩阵要在 Web、`/v1`、官方 CLI 三个通道上结果一致；并用 mock 模型记录下来的完整 prompt，证明越权内容从未进入模型上下文。
  - 索引生命周期用故障注入验证四种情况：自动重试、失败上限、手动重试、重启恢复。
  - 工具凭证隔离用 mock MCP 的调用记录来验证。
- **最大风险：**
  - 上游能否在 Node 24、arm64、4.8 GiB 且没有 swap 的 VM 中完成依赖安装和构建。U1 和 U3 最先验证这一点。
  - `/v1` 的 70 个路由收口时不能漏掉任何一个。
  - MCP 客户端是共享的，按次注入凭证时不能串到别的用户。
- **停止条件：**
  - U3 无法在 ckb VM 中复现上游：停止，按 ADR-0001 的翻转条件回到选型。
  - 某项需求被证明必须做文档级 ACL，或必须替换、改造 LanceDB 引擎本身：停止，交还需求方决定。U8 和 U10 中计划内的 lance provider 适配与行字段扩展不属于此列。
  - 涉及 commit、push 或对外发布：等待用户授权。
- **执行画像与尾部归属：**
  - 按 Phase A→G 顺序推进；U2 和 U13 不依赖其他单元，可与基线并行。
  - `spec-work` 负责执行、验证和收尾。
  - 本地提交、推送、提交上游 PR 都需要用户另行授权，目前均未授权。

---

## Product Contract

### Summary

在 ckb 隔离环境中，基于 AnythingLLM 交付一个两部门的企业知识助手 MVP，包含四方面能力：
- 部门级文档可见范围，贯穿检索、模型上下文、引用、预览/下载和 CLI；
- 有持久化状态和重试的索引，以及明确的删除/更新一致性策略；
- 员工在两个模型端点中，选择被允许的模型提问；
- 只读 mock MCP 工具，按授权、用用户本人的凭证执行，每次调用都可审计。

同时交付演示文档、测试，以及架构与贡献记录。

### Problem Frame

企业内部知识助手的核心风险是"看得见不该看的"。如果权限只在页面上隐藏，模型或 API 其实早已拿到越权内容。

AnythingLLM 的 Web 路径按工作区隔离，这一块是可靠的，但其余环节都有缺口：
- 开发者 API 的 key 不携带用户身份，官方 CLI 因此可以绕过部门隔离；
- 索引进度只存在内存里，失败不落库；
- 删除文档时不清理缓存，而且历史引用会把已删内容重新回填进模型；
- MCP 工具全员共享，没有凭证区分，也没有调用记录。

本计划要在复用上游的前提下补齐这些环节，并用可重复的测试证明 Web 与 CLI 的权限一致。

### Actors

- A1. 管理员：导入文档、设置部门可见范围，管理用户、模型白名单和工具授权，可查看全部调用记录。
- A2. 研发部员工（演示账号 `alice`）。
- A3. 财务部员工（演示账号 `bob`）。
- A4. 官方 CLI：是 A2/A3 本人使用的另一个通道，凭绑定本人的 API Key 访问。

### Key Flows

- F1. 导入与可见范围
  - **Trigger:** 管理员上传 PDF/TXT，并选择所属部门。
  - **Steps:** 上传 → 解析 → 加入部门工作区 → 入队索引。
  - **Outcome:** 文档只对该部门成员可检索、可引用。
- F2. 后台索引
  - **Steps:** 状态依次为 排队 → 处理中 → 成功或失败；支持自动重试、手动重试、重启后恢复，以及更新和删除。
  - **Outcome:** 状态持久化，刷新页面或重启服务后仍然可见。
- F3. 提问
  - **Steps:** 员工选择一个允许的模型 → 提问 → 检索前按部门过滤 → 流式回答 → 返回引用。
- F4. 引用定位
  - **Steps:** 点击引用 → 查看页码与片段 → 定位到原文并高亮 → 下载原件。
  - **Outcome:** 文档删除后，引用只显示"已删除"。
- F5. 工具调用
  - **Steps:** 员工在 agent 会话中请求 → 检查部门授权 → 注入本人凭证 → 执行工具（非只读工具需先确认）→ 展示结果或错误 → 写入调用记录。
- F6. CLI 一致性
  - **Steps:** 员工用绑定本人的 key 运行官方 CLI。
  - **Outcome:** 可见范围和拒绝结果与 Web 完全相同。
- F7. 个人 Key 与工具凭证管理
  - **Steps:** 员工在个人设置中创建或吊销绑定本人的 API Key（secret 只显示一次），并设置、替换或删除自己的工具凭证（只写不回显）。
  - **Outcome:** 员工无需管理员经手，就能获得 CLI 身份和工具凭证；管理员只能看到 key 的归属，以及凭证是否已配置。

### Requirements

**底座与交付方式**

- R1. 选择开源底座并固定 commit。优先复用已有的客户端、RAG、连接器和权限机制。不重写向量数据库，不另造 API 网关，不要求接入全部企业连接器。
- R2. 先在隔离环境中复现上游，再完成一个真实缺口的完整增量，然后完成 MVP。所有安装、构建、运行和测试都在专属隔离环境中进行。

**身份与组织**

- R3. 两个部门、两名普通用户、一名管理员。
- R4. 网页和 CLI 使用同一身份与权限。CLI 复用官方实现，只有确实缺失某能力时，才添加调用同一 API 的轻量客户端。
- R16. 员工自助管理绑定本人的 API Key 和工具凭证。凭证只写不回显，管理员不能读取员工的凭证。（由 R4、R11 推导，见 Assumptions）

**文档权限**

- R5. 管理员导入本地 PDF/TXT，并设置可见范围。
- R6. 权限贯穿上传、索引、检索、模型上下文、引用详情和下载。在检索之前过滤，越权内容不得进入模型上下文。

**索引生命周期**

- R7. 后台索引，索引状态持久化，失败可重试。
- R8. 文档更新、删除后结果正确。删除后，旧 chunk、缓存与引用遵守明确的一致性策略。

**问答与模型**

- R9. 提供两个可配置的模型端点，员工只能选择被允许的模型提问。
- R10. 网页聊天流式回答并返回引用，引用能定位到可访问的实际内容。

**工具调用**

- R11. 一个只读 mock MCP 工具按授权调用。MCP 按用户权限与凭证执行，两名用户的工具凭证互相隔离。
- R12. 记录工具调用状态，能查看调用结果和调用记录。涉及写操作时需要确认。

**Web 体验**

- R13. Web 展示索引进度、流式回答、引用定位和工具错误。

**交付物与测试口径**

- R14. 交付代码、演示文档、权限回归测试、索引测试、启动说明，以及架构与贡献记录。
- R15. 缺真实模型时使用 mock，并明确区分工程测试与模型效果评测。

### Acceptance Examples

- AE1. Covers R4, R6. 跨部门不泄露
  - **Given:** alice 属研发部，bob 属财务部，两个部门各有一份带唯一暗号的文档。
  - **When:** alice 分别经 Web、`/v1`、官方 CLI 询问财务部文档的内容；按 docId 直接请求财务部文档的内容与原件；并查看自己回答里的引用。
  - **Then:** 回答、引用、mock 模型收到的 prompt 中，都不出现财务部的暗号；所有直接请求都被拒绝。
- AE2. Covers R8. 更新与删除
  - **Given:** 研发部文档 v1 已索引完成。
  - **When:** 管理员上传 v2 替换它。
  - **Then:** 新的提问只命中 v2 的内容。
  - **When:** 管理员删除该文档。
  - **Then:** 检索不再命中它；旧回答中的引用显示"已删除"且不含文本；原件下载被拒绝；模型上下文不再回填它的片段。
- AE3. Covers R4. Web 与 CLI 一致
  - **Given:** 同一个用户。
  - **When:** 分别在 Web 和官方 CLI 中列出可用工作区，并对本部门和他部门提问。
  - **Then:** 两个通道看到的工作区相同；对他部门的请求都被拒绝；对本部门提问时，Web 与 CLI 所用的 `/v1` 接口返回的 sources 文档集合相同。官方 CLI 不打印引用，所以 CLI 通道只断言回答内容和拒绝结果。
- AE4. Covers R11, R16. 工具凭证隔离
  - **Given:** alice 和 bob 各自配置了 mock 工单系统的凭证。
  - **When:** 两人分别调用只读的工单查询工具，包括同时并发调用。
  - **Then:** mock MCP 收到的凭证与调用者一一对应；任何一方都拿不到对方的数据；日志和聊天记录中都没有凭证明文。
- AE5. Covers R10, R13. 引用定位
  - **Given:** alice 的回答引用了研发部某份 PDF 的第 2 页。
  - **When:** 她点击该引用，并选择"定位原文"。
  - **Then:** 打开该文档第 2 页的文本，被引用的片段高亮显示，并可以下载原件。如果文档已删除或她无权访问，只显示"已删除 / 无权访问"。
- AE6. Covers R7, R13. 失败重试与恢复
  - **Given:** 嵌入端点前两次调用会失败。
  - **When:** 管理员导入一份文档。
  - **Then:** 任务自动重试并最终成功，界面显示重试次数。
  - 如果失败次数超过上限，界面显示失败原因和"重试"按钮，手动重试后成功。
  - 服务重启后，未完成的任务继续执行。
- AE7. Covers R9. 模型白名单
  - **Given:** 财务部只允许使用模型 A。
  - **When:** bob 选择模型 B 提问（无论经 Web 还是 `/v1`）。
  - **Then:** 请求被拒绝，工作区设置保持不变。
  - 如果他选择模型 A，由端点 A 收到这次请求。
- AE8. Covers R12. 写操作确认与调用记录
  - **Given:** 存在一个非只读的测试工具。
  - **When:** 员工在 Web 中触发它。
  - **Then:** 先出现确认卡，确认之后才执行。
  - 如果经 CLI 或 `/v1` 触发，请求被拒绝，并提示需要到 Web 确认。
  - 所有调用（成功、失败、拒绝、缺少凭证）都出现在调用记录中；员工只能看到自己的记录，管理员能看到全部。

### Success Criteria

- AE1 至 AE8 的接口与后端断言全部由 `tests/e2e` 自动化覆盖，并在 ckb 环境中通过；AE5、AE6、AE8 中的界面表现由 UI 运行验证覆盖，并留存截图。
- 上游 jest 基线不回退；新增的后端逻辑都有对应的 jest 用例。
- 从空环境出发，按启动说明可以一键起栈、播种演示数据，并跑通演示流程。
- 评审不读代码，也能从交付文档中理解：权限在哪里强制执行、一致性策略是什么、改动了上游的哪些部分。

### Scope Boundaries

#### Deferred to Follow-Up Work

- SSO/LDAP/SCIM，以及真实的企业连接器。
- 部门内部的文档级 ACL；一份文档对多个部门共享但不重复嵌入。
- Key 轮换与过期；CLI 写操作的带外确认；官方 CLI 打印引用（API 已经返回 sources，只是 CLI 不显示）。
- 员工可见的部门文档清单页。
- 聊天侧新功能的移动端版本（模型选择、引用定位与下载、工具状态卡）；MVP 只验证桌面端。
- 调用记录的保留期限与清理策略；生产环境中 per_user 凭证必须经 HTTPS 发送，并限制 MCP 的目标地址。
- 扫描版 PDF 的 OCR 页码映射。
- 真实模型的回答质量评测；生产级高可用部署。

#### Outside this product's identity

- 自建聊天前端、API 网关或向量数据库。
- 替换 AnythingLLM 的 RAG 主链路。

### Dependencies

- ckb 隔离 VM（`env/`），以及拉取 Docker 镜像、下载 npm/yarn 依赖所需的外网访问。
- 上游 `Mintplex-Labs/anything-llm@b01447009150507ae0cfd1304e3492fcaf2a92d8` 与 `Mintplex-Labs/anything-llm-cli@00fcd8592c47e6ee56c71c8afdfb92aad56f7a11`。
- bun（固定版本，用于构建 CLI），以及 `@modelcontextprotocol/sdk`（版本与上游 server 的 lock 文件一致，用于 mock MCP）。

### Compatibility

- 单用户模式下，开发者 API Key 的行为不变。
- 多用户模式下，升级前已存在的开发者 API Key 默认停用。管理员需逐个确认其归属后重新启用，或为员工重发绑定本人的 key（KTD4）。
- `/v1` 的行为变化写入贡献记录：身份来自 key；员工 key 只能访问本部门；管理类接口仅管理员可用。

### Sources

- 用户原始需求（2026-11-27 对话）。
- `docs/architecture/adr-0001-base-selection.md`。

---

## Planning Contract

Product Contract 的确认状态：R1–R15 与 AE1–AE8 直接转述自用户需求，属于 inherited；Assumptions 一节中的推断未经用户逐条确认，属于 unconfirmed。选型、计划、实现与评审都由同一个模型完成，不代表任何独立的人工批准。

### Key Technical Decisions

- KTD1. 上游以"原样导入 + 原地修改"的方式纳入本仓库（姿态：extend）。
  - 把 `b0144700` 的 `git archive` 原样放入 `upstream/anything-llm/`，不保留嵌套的 `.git`。
  - `upstream/UPSTREAM.md` 记录来源 URL、SHA、版本距离、导入日期，以及一条可复核的命令。
  - 贡献记录由 `scripts/export-patches.sh` 生成：拿同一 SHA 的纯净副本与 `upstream/anything-llm/` 做对比，输出 patch。
  - 理由：评审能直接看到完整代码，贡献就是 diff。
  - 否决方案：git submodule 加构建时打补丁（开发和评审都不便）；只给 fork 链接（交付物里不含代码）。
- KTD2. 运行拓扑与隔离。
  - 应用栈定义在 `env/compose.app.yml`，compose 项目名为 `ckb`，包含：
    - `anythingllm`：由 `upstream/anything-llm/docker/Dockerfile` 构建，挂存储卷，仅发布 `127.0.0.1:13001`。
    - `mock-llm-a`、`mock-llm-b`、`mock-mcp`：只在内网中，不发布端口。
    - devbox 加入同一网络 `ckb-net`，负责跑测试和 CLI。
  - 部署加固：
    - `NODE_ENV=production`；
    - `JWT_SECRET`、`SIG_KEY`、`SIG_SALT` 固定，来自一次性生成、已加入 gitignore 的 `env/app.env`；
    - `DISABLE_TELEMETRY=true`；
    - `memory_enabled=false`；
    - collector 不对外发布。
  - 理由：沿用上游支持的 Docker 路径；整个栈只发布一个端口，满足隔离策略。另外 `SIG_KEY`/`SIG_SALT` 如果不固定，上游会自动生成，容器重建后已加密的凭证就失效了。
  - 关闭 memory 的原因：`global` 作用域的记忆会被注入同一用户的所有工作区，管理员或调岗员工会因此把一个部门的信息带进另一个部门的上下文。
- KTD3. 部门 = 工作区，检索前隔离复用上游的 namespace 机制（姿态：reuse）。
  - 三条聊天路径都先完成成员校验和工作区解析，再发起向量查询：Web stream、`/v1` 的 `apiChatHandler`、OpenAI 兼容接口。
  - 不做文档级 ACL；只使用 admin 和 default 两种角色。
  - 理由：见 ADR-0001。隔离是结构性的，而且可以用 mock 模型记录的 prompt 直接证明。
- KTD4. 真实缺口：API Key 绑定用户（姿态：extend，作为可提交上游的增量）。
  - `api_keys` 表新增字段：`userId`（外键指向 users，级联删除）、`secretHash`（SHA-256）、`secretPrefix`、`lastUsedAt`、`legacyDisabled`。
  - 迁移时，把 `createdBy` 指向现存用户的旧 key 绑定到该用户，同时置 `legacyDisabled`。管理员可以确认现有归属，也可以改绑到其他用户，然后重新启用（改绑写入事件日志）；也可以直接重发。这样存量 key 不会在无人确认的情况下，继承创建者（通常是管理员）的身份。
  - 多用户模式下，key 必须解析出一个有效用户，并写入 `response.locals.user`。未绑定用户、用户已停用、legacy 未确认，返回 401；未知或已吊销的 key 沿用上游语义，返回 403。单用户模式的行为不变。
  - secret 只在创建时展示一次，校验时只比对哈希。启动时由一次性升级步骤把所有旧明文 secret 计算为哈希，并清空明文列；运行时不保留明文比对的回退分支。
  - 用户可以自助创建、吊销自己的 key；管理员能看到每个 key 的归属用户，可以为指定用户代发 key，也可以吊销任意 key。
  - `createdBy` 记录签发人，`userId` 记录归属人，二者合起来区分管理员代发的 key 和员工自建的 key；`/v1` 通道的工具调用记录还保存 key 前缀（KTD10）。聊天记录只归属到用户，不另加字段。
  - 理由：
    - 携带身份的 key 等同于会话凭证，应当以哈希形式存储（与上游 #6661 的提议一致）；
    - 对无身份的 key 采取 fail-closed，Web/CLI 同一身份才不会被一把隐藏的超级 key 破坏；
    - 把旧 key 绑定给创建者但默认停用：既保留可追溯的归属，又不会让未经确认的存量 key 继续携带管理员权限。
  - 否决方案：
    - 保留实例级 key：等于留下一把超级钥匙；
    - 只由管理员代发 key：管理员会知道员工的 secret；
    - 先做 scopes（上游 PR #7227）：与用户绑定是正交的两件事，以后可以组合。
- KTD5. `/v1` 访问分级：默认拒绝的路由策略表（姿态：extend）。
  - 每个 `/v1` 路由声明一个访问级别：
    - `authenticated`：key 有效且绑定未停用的用户即可。只用于 `/v1/auth`，官方 CLI 启动时用它校验 key；
    - `member`：工作区范围的只读与对话操作，经 `getWithUser` 做成员校验，包括读取工作区、chat、stream-chat、vector-search 和读取聊天记录；
    - `self`：只能访问 key 所属用户自己的 thread 和聊天；
    - `admin`：仅管理员。
  - 工作区路径下的写操作全部是 `admin` 级：新建工作区、删除工作区、更新设置、更新嵌入、置顶、替换文档，以及编辑 `allowedModels` 与 `allowedMcpServers`。
  - 默认员工只能使用 `authenticated`、`member`、`self` 三类路由；其余全部仅限管理员，包括文档读写、admin、系统设置、用户管理、embed、MCP 服务写操作和导出。
  - 身份只来自 key：
    - 非管理员请求体里的 `userId` 一律忽略；管理员可以代他人操作，以兼容自动化脚本；
    - 聊天和 thread 记录 `user_id`；
    - thread 只能由所有者访问。
  - OpenAI 兼容接口的模型列表和聊天只开放给用户所属的工作区。
  - `/v1/system/env-dump` 保持上游原样，不鉴权。它不接收输入、不返回内容，上游 SECURITY.md 明确说明不是漏洞（考虑过、不改动）。它在策略表中登记为显式的"公开"豁免，是唯一不属于上述四个级别的路由。
  - 加一个路由清单测试：枚举 Express 路由表，任何没有访问级别的 `/v1` 路由都让测试失败。
  - 理由：默认员工在 `/v1` 上的权限与 Web 一致（R4）；清单测试防止"漏一条即泄露"。
- KTD6. 后台索引：持久化任务表加进程内单一 worker（新增边界，同时扩展 `addDocuments`）。
  - 新表 `document_index_jobs`，字段包括：
    - `workspaceId`、`docpath`；
    - `operation`：`embed`、`replace` 或 `purge`；
    - `targetDocId`；
    - `status`：`queued`、`processing`、`succeeded`、`failed`、`cancelled`；
    - `attempts`、`maxAttempts`（默认 3）、`nextRunAt`、`lastError`、`lockedAt`、`createdBy`，以及时间戳。
  - `targetDocId` 在入队时就固定：
    - `embed` 与 `replace` 的 `targetDocId` 是入队时预生成的新 docId；
    - `replace` 另有 `replacesDocId`，记录被替换的旧文档；
    - `purge` 的 `targetDocId` 是要清理的文档。
  - 同一个"工作区 + 文档"同时只允许存在一个活动的 `embed` 或 `replace` 任务；`purge` 不受这条限制。
  - 删除或移除文档时：
    - 把该"工作区 + 文档"上排队中的 `embed` 和 `replace` 置为 `cancelled`；
    - 给处理中的任务置取消标志。worker 在写入 `workspace_documents` 之前检查该标志，发现已取消就放弃，不写记录；
    - 然后入队 `purge`，由它清理已写入的向量。这样已删除的文档不会被一个正在进行的嵌入重新写回。
  - worker 的行为：
    - 在 server 进程内单线程循环，一次只处理一个任务；
    - 每次尝试开始前，先按 `targetDocId` 删除上次尝试可能写入的 lance 行和 `document_vectors`，再重新嵌入。这样重试和重启恢复都不会留下孤儿或重复 chunk；
    - 每次尝试有硬超时（默认 10 分钟），超时按可重试失败处理，避免一次挂起的调用卡死整个队列；
    - 重试退避从 10 秒到 60 秒；
    - 启动时把遗留在 `processing` 状态的任务重新入队。单进程只有一个 worker，同一任务不会被并发执行，所以运行期间不回收租约。
  - LanceDB 的写入者：
    - 所有嵌入、替换和清理都只经 worker 执行。
    - 删除请求同步删除 `workspace_documents` 记录，使文档立即不可见；然后入队一个高优先级的 `purge` 任务删除向量（见 KTD7）。
    - 仍在 worker 之外写 LanceDB 的上游路径（实验性的 live sync 任务），与 worker 共用同一把进程内、按 namespace 的写锁。
  - 入队点：Web 的 `update-embeddings`（新增文档部分）、`upload-and-embed`、`/v1` 上的对应接口，以及替换接口。这些接口立即返回任务 id。
  - 把单文档的嵌入逻辑从 `Document.addDocuments` 中抽出来，由 worker 调用。SSE 进度事件继续沿用，另加一个持久化的状态查询接口，供页面刷新后读取。
  - worker 与上游 `BackgroundService` 一样，在 `server/utils/boot/index.js` 的启动回调中启动。
  - 理由：
    - 上游 Bree 子进程方案在进程崩溃时会丢失状态，而且只覆盖 native 嵌入器；
    - `document_sync_queues` 是用来重抓链接的，语义不同；
    - 单一 worker 可以避免 LanceDB 的并发写入竞态。
  - 否决方案：Redis/BullMQ（要新增服务，超出资源预算）；每个工作区一个子进程。
- KTD7. 删除与更新的一致性策略（姿态：extend；完整策略写入 `docs/architecture/consistency-policy.md`）。
  - 写入向量时给每个 chunk 带上 `docId`（缓存路径同样处理）。检索只保留 `docId` 属于该工作区活动文档（即 `workspace_documents` 中现存记录）的 chunk：有该列时直接预过滤，没有时退化为检索后过滤。
  - **从部门移除：**
    1. 请求内同步删除 `workspace_documents` 记录，文档立即不可见；
    2. 入队一个高优先级的 `purge` 任务，由 worker 删除向量和 `document_vectors`，失败按任务重试；
    3. 当已没有任何工作区引用该文档路径时，`purge` 任务同时清除对应的向量缓存。
  - **从文档库删除：** 对每个引用它的工作区执行上述步骤，并额外删除解析后的 JSON 和原件。
  - **替换（更新）：**
    1. 新版本以新的 docId 嵌入，此时处于非活动状态；
    2. 嵌入成功后，在一个数据库事务里启用新记录、删除旧记录；
    3. 清理旧向量；
    4. 如果嵌入失败，旧版本继续对外服务，任务显示为失败。
  - **历史引用：** 所有读取路径（Web 历史、thread 历史、`/v1` 历史、导出）和 `fillSourceWindow` 都把非活动文档的引用视为墓碑 `{docId, title, deleted: true}`，不带文本。`purge` 任务还会把已存储的 sources 改写为墓碑。
  - **一致性保证：**
    - 删除或替换请求完成时，检索和引用就已反映新状态（read-your-delete）；
    - 物理清理是最终一致的，重试过程可见；
    - 已经生成的回答正文属于会话记录，不做改写。
  - 理由：R8 要求一个明确的策略；用活动 docId 过滤，不依赖 LanceDB 事务也能实现原子切换。
- KTD8. 原文保留与引用定位（姿态：扩展 collector、切分器和 lance；新增接口）。
  - collector 处理完上传文件后，把原件复制到 `STORAGE_DIR/originals/`，并在文档 JSON 中记录相对路径，而不是像现在这样直接删除。PDF 额外记录拼接后正文中每一页的起始字符偏移。
  - `TextSplitter` 新增一个记录偏移的模式。lance 行存储 `page`、`chunkStart`、`chunkEnd`。sources 透出这三个字段以及 `docId`，并去掉 `url` 中的 `file://` 绝对路径。
  - 新增两个接口，Web（JWT）和 `/v1`（member）各一套：
    - 按 docId 读取文档内容：返回该页文本和需要高亮的偏移；
    - 下载原件：以 attachment 方式返回，并带 `nosniff`。
  - 两个接口都要求：请求者是该工作区成员，且文档在该工作区处于活动状态。文档不存在和文档属于其他部门，统一返回 404。
  - 访问判定只写一份 `canAccessDocument`，由 Web、`/v1` 和引用三处共用。
- KTD9. 两个模型端点与会话级模型白名单（姿态：复用现有 provider，新增白名单）。
  - 端点 A 用 `generic-openai` 指向 `mock-llm-a`，端点 B 用 `litellm` 指向 `mock-llm-b`，都通过环境变量配置，不改 provider 代码。
  - 工作区新增 `allowedModels`（由 `{provider, model}` 组成的 JSON 列表），由管理员编辑。白名单为空时，只能使用工作区默认模型；白名单非空时，工作区默认模型必须在其中，保存时校验。
  - 聊天请求可以携带一个 `model` 选择，适用于 Web 的 stream-chat 和 `/v1` 的 chat、stream-chat。服务端按白名单校验这个选择；选择不会写回工作区设置；不传则使用工作区的 `chatProvider`/`chatModel`。
  - 选择不在白名单内时返回 403，错误中附带当前允许的模型列表。前端据此清除失效的本地选择，回退到默认模型并提示用户。
  - 模型选择器对所有成员可见，只列出白名单内的模型。只有一个可选模型时显示为只读标签，让员工知道当前回答用的是哪个模型。
  - 理由：provider 的 base URL 是进程级环境变量，同一 provider 只能有一个；用两个 provider 才能得到两个可独立配置的端点。上游的 Model Router 是按 prompt 自动路由的规则引擎，不是允许列表，不能拿来复用。
  - 否决方案：改造 generic-openai 支持多个 base URL（等于 fork provider 层）。
- KTD10. MCP：部门授权 + 用户凭证注入 + 非只读确认 + 审计（姿态：组合上游的 forwardIdentity 与审批机制；新增数据表）。
  - **服务器配置**：在 `anythingllm` 配置块中新增两项（只增不改）：
    - `credential: {mode: "per_user", header, scheme}`；
    - `readOnlyTools: [...]`：服务端维护的只读工具白名单。MCP 自带的 annotations 只用作界面提示，不作为判定依据。
  - **部门授权**：
    - 工作区新增 `allowedMcpServers`，由管理员编辑，决定该部门能看到哪些 MCP 服务的工具。
    - 在 `MCPCompatibilityLayer.convertServerToolsToPlugins` 处按部门过滤；每次调用时，再在工具 handler 内按当前成员关系和白名单复核一遍。
    - Web 的 `AgentHandler` 和 `/v1` 的 `EphemeralAgentHandler` 共用这两处检查。
  - **用户凭证**：
    - 新表 `user_mcp_credentials`，存 `userId`、`serverName`，以及用 EncryptionManager 加密后的凭证。
    - 用户可以设置、替换、删除自己的凭证，接口只写不回显；管理员只能看到"某用户是否已配置"。
    - 每次调用时，由身份 ALS 上下文为 `per_user` 模式的服务注入调用者本人的凭证头。凭证缺失时在发出请求前就失败（fail closed）。
  - **写操作确认**：非只读工具在 Web 中必须先经过 `requestToolApproval`；非交互通道（CLI、`/v1`）直接拒绝，记为 `approval_required`。
  - **审计**：`tool_call_logs.status` 只取以下落库的出口状态，括号内为界面标签：
    - `succeeded`（成功）：经过确认才执行的调用另记 `approved = true`；
    - `failed`（失败，附错误）；
    - `denied`（无权限）：部门未授权该服务，或成员关系已撤销；
    - `credential_missing`（缺少凭证）；
    - `approval_required`（需到 Web 确认）：只出现在 api 通道，即非只读工具被直接拒绝；
    - `approval_rejected`（已拒绝）：用户在确认卡上拒绝；
    - `approval_timeout`（确认已超时）；
    - `timeout`（调用超时）。
  - 每条记录包含用户、工作区、通道、服务、工具、脱敏后的参数、耗时、错误，以及经过脱敏和截断的结果预览；`api` 通道的记录还保存 key 前缀。用户只能读自己的记录，管理员可读全部。
  - **传输限制**：`per_user` 模式的服务只支持 HTTP 类传输，因为 stdio 无法逐次注入凭证。
  - 理由：对应 R11 和 R12。上游 forwardIdentity 已经提供了并发安全的逐次调用上下文；按部门授权与 KTD3 的"部门 = 工作区"一致。
  - 否决方案：
    - 用户到工具的单独授权表：多一张表，需求里没有这项要求；
    - 凭证只由 MCP 服务端按透传的身份头保存：MCP 服务端必须无条件信任这些头，也展示不出客户端侧的隔离。
- KTD11. 官方 CLI 原样复用（姿态：reuse）。
  - 在隔离环境内，用固定版本的 bun 从固定源码构建 CLI，通过包装脚本 `cli/any` 运行。
  - 每个用户通过环境变量配置：`ANYTHING_LLM_API_KEY`、`ANYTHING_LLM_BASE_URL`、`ANYTHING_LLM_DEFAULT_WORKSPACE_SLUG`。
  - CLI 不改代码。它在未指定工作区时会自动创建默认工作区，default 用户做这一步会被拒绝。这与 Web 端的权限一致，属于正确行为；演示配置里直接指定工作区 slug。
  - 不给 CLI 增加打印引用的功能（列为后续工作）。`/v1` 响应中携带 sources 这一点，由 API 测试来断言。
- KTD12. 测试分三层。
  - L1：上游风格的 jest 测试。被测的中间件用真实代码，只有不在测试范围内的模型层才 mock。
  - L2：黑盒 e2e 测试，放在 `tests/e2e`，用 `node:test` 编写、不引入任何依赖，在 devbox 内对运行中的应用栈执行。覆盖 AE1–AE8，并借助 mock 模型的 prompt 记录和 mock MCP 的调用记录做断言。
  - L3：用 agent-browser 做 UI 运行验证，并保存截图。
  - 工程测试只断言系统性质（权限、上下文、状态、引用），不评估模型效果。模型效果评测不在本次范围内，单独写入文档说明（R15）。
- KTD13. Mock 模型的设计（用 Node 标准库实现，不加依赖）。
  - 提供 OpenAI 兼容的三个接口：
    - `/v1/models`；
    - `/v1/chat/completions`：同时支持 SSE 流式和非流式，流式以 `[DONE]` 结束；
    - `/v1/embeddings`：确定性的哈希词袋向量，维度固定。
  - 回答内容会列出模型实际收到的上下文中带有哪些暗号标记，从而保证回答可预测。
  - 另有两个只在内网开放、需要测试令牌的检查接口：`/__log` 查看请求记录，`/__faults` 注入失败或延迟。
  - 模拟原生工具调用。上游 agent 对 `generic-openai` 和 `litellm` 默认使用 OpenAI 兼容的 `tools`/`tool_calls`：流式路径解析 `delta.tool_calls`（`server/utils/agents/aibitat/providers/helpers/tooled.js` 中的 `tooledStream`），非流式路径读取 `message.tool_calls`（同文件的 `tooledComplete`）。mock 按确定性规则响应：
    - 请求带有 `tools`，且最后一条用户消息命中某个工具的触发词时，返回对该工具的 `tool_calls`；
    - 收到 `role: "tool"` 的结果消息后，返回对结果的文字总结；
    - 流式与非流式两种格式都要支持。
  - 理由：不模拟上游实际使用的工具调用协议，就无法在没有真实模型的情况下端到端演示和测试 MCP 流程。
- KTD14. 前端改动遵循上游约定（姿态：extend）。
  - 在已有组件上扩展：Citation、SourcesSidebar、WorkspaceFileRow、EmbeddingProgressContext、ApiKeys 页面、AccountModal、ToolApprovalRequest、StatusResponse。
  - 新增的弹窗要补齐无障碍细节：`role="dialog"`、关联标题、打开时聚焦、关闭后把焦点还回原处、支持 Esc 关闭。
  - MVP 只做桌面端，移动端版本列为后续工作（见 Scope Boundaries）。
  - 任务状态、工具状态卡和确认卡的状态变化写入 aria-live 区域。
  - 确认卡出现时，焦点移到确认卡容器（`role="alertdialog"`，带标题），默认落在"拒绝"上，避免正在打字的用户误触执行写操作；确认卡处理完或超时后，焦点回到聊天输入框。
  - i18n：新增文案的 `en` 与 `zh` 写真实文本，其余语言由 `scripts/i18n-sync.mjs` 用英文补齐，最后用 `yarn translations:verify` 校验。
- KTD15. Agent WebSocket 握手绑定已认证的 Web 会话（姿态：extend）。
  - 上游的 `/agent-invocation/:uuid` 只凭一次性 UUID 建立连接。连接方能读取会话输出，也能响应确认请求，所以 UUID 一旦泄露，确认这道人工闸门就可以被绕过。
  - 改为握手时携带当前用户的 JWT。服务端校验 JWT 中的用户与 invocation 记录的用户一致，不一致则拒绝连接。
  - 传输方式：浏览器原生 WebSocket 不能设置 Authorization 头，所以 JWT 经 `Sec-WebSocket-Protocol` 子协议传递，服务端校验后只回显协议名，不回显令牌。JWT 不得出现在 URL 中，服务端日志不记录该请求头。
  - 授权判定和凭证选择仍在每次工具调用时，依据服务端记录的 invocation 用户与工作区进行（见 KTD10）。
- KTD16. 真实缺口的打包方式。U4 至 U6 最先在纯净的上游基线上完成；在后续单元改动同一批文件之前，先把它们导出为一个独立 patch，并写好上游 PR 说明。

### High-Level Technical Design

**组件拓扑（全部位于 ckb VM 内）**

```mermaid
flowchart TB
  subgraph host[主机]
    browser[浏览器]
    cliuser[终端]
  end
  subgraph vm[ckb VM / docker 网络 ckb-net]
    subgraph app[anythingllm 容器 127.0.0.1:13001]
      fe[前端 静态资源]
      srv[server: Web API 与 /api/v1]
      worker[索引 worker]
      col[collector]
      db[(SQLite)]
      lance[(LanceDB namespace=工作区)]
      store[(storage: documents / originals / vector-cache)]
    end
    mla[mock-llm-a: generic-openai 端点与嵌入]
    mlb[mock-llm-b: litellm 端点]
    mcp[mock-mcp: 只读工单工具]
    devbox[devbox: e2e 测试与官方 CLI]
  end
  browser --> fe --> srv
  cliuser --> devbox
  devbox -->|/api/v1 + 用户 key| srv
  srv --> col --> store
  srv --> worker --> lance
  worker --> mla
  srv --> lance
  srv --> db
  srv -->|chat| mla
  srv -->|chat| mlb
  srv -->|tools + 用户凭证| mcp
```

**权限强制点**

| 资源 | Web（JWT） | `/v1` 与 CLI（用户 key） | 强制位置 |
|---|---|---|---|
| 工作区与检索 | `validWorkspaceSlug` → `getWithUser` | `apiWorkspaceMember` → `getWithUser` | 向量查询之前（namespace = 工作区） |
| 模型上下文 | 同上，另加活动 docId 过滤与回填过滤 | 同上 | `stream.js`、`apiChatHandler.js`、`openaiCompatible.js`、`fillSourceWindow` |
| 引用与历史 | 墓碑解析 | 墓碑解析 | 共用的 sources 解析函数 |
| 文档内容与原件 | `canAccessDocument` | `canAccessDocument` | 新增的内容 / 原件接口 |
| 管理类操作 | 角色中间件 | `apiAdminOnly` | 路由级 |
| Agent 会话 | 握手 JWT 必须与 invocation 用户一致 | 不经 WebSocket（`/v1` 使用临时 agent） | WebSocket 握手 |
| 工具 | 部门白名单 + handler 复核 + 用户凭证 | 同上，非只读工具一律拒绝 | MCP 兼容层与 handler |

**`/v1` 访问分级的判定**

```mermaid
flowchart TB
  req[请求 /api/v1/...] --> key{key 有效?}
  key -->|否| r403[403]
  key -->|是| mode{多用户模式?}
  mode -->|否| legacy[上游原行为]
  mode -->|是| bound{key 绑定了未停用的用户?}
  bound -->|否| r401[401]
  bound -->|是| cls{路由访问级别}
  cls -->|authenticated| ok
  cls -->|admin| isadmin{用户是 admin?}
  isadmin -->|否| r403b[403]
  isadmin -->|是| ok[执行]
  cls -->|member| mem{getWithUser 能取到该工作区?}
  mem -->|否| r404[404]
  mem -->|是| ok
  cls -->|self| own{资源属于该用户?}
  own -->|否| r404
  own -->|是| ok
```

**索引任务状态机**

```mermaid
stateDiagram-v2
  [*] --> queued: 入队
  queued --> processing: worker 领取
  processing --> succeeded: 嵌入成功
  processing --> queued: 可重试的失败且 attempts < max（设置 nextRunAt）
  processing --> failed: 不可重试，或 attempts 达到上限
  processing --> queued: 启动时恢复 / 单次尝试超时（按可重试失败处理）
  failed --> queued: 管理员手动重试（attempts 归零）
  queued --> cancelled: 文档在排队期间被移除或被替换
  processing --> cancelled: 处理中文档被移除（worker 在写入记录前检查取消标志并放弃，向量由随后的 purge 清理）
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
```

**替换与删除时序（一致性策略）**

```mermaid
sequenceDiagram
  participant A as 管理员
  participant S as server
  participant W as worker
  participant L as LanceDB
  participant D as SQLite
  A->>S: 上传 v2 替换文档 X
  S->>D: 入队 replace 任务（targetDocId=预生成的 Y，replacesDocId=X）
  W->>D: 领取任务
  W->>L: 以新 docId Y 写入 chunk（Y 尚未活动，检索时被过滤）
  W->>D: 事务：创建记录 Y，删除记录 X
  Note over S,L: 从此刻起检索只命中 Y，X 的引用变成墓碑
  W->>L: 删除 X 的向量
  W->>D: 删除 X 的 document_vectors，清理缓存，改写已存引用
  A->>S: 删除文档 Y
  S->>D: 删除记录 Y（立即不可见），并入队 purge 任务
  W->>L: 删除 Y 的向量（失败按任务重试）
  W->>D: 删除 Y 的 document_vectors，清理缓存，改写已存引用
```

**MCP 工具调用**

```mermaid
sequenceDiagram
  participant U as 员工（Web agent / CLI）
  participant S as server（MCP 兼容层）
  participant C as 凭证存储
  participant M as mock-mcp
  participant G as tool_call_logs
  U->>S: agent 决定调用 ticket_lookup
  S->>S: 复核成员关系与部门 allowedMcpServers
  alt 未授权
    S->>G: denied
  else 非只读工具
    S->>U: Web 弹出确认卡；CLI 或 /v1 直接拒绝（approval_required）
  end
  S->>C: 解密调用者本人的凭证
  alt 缺少凭证
    S->>G: credential_missing（不发出请求）
  else
    S->>M: callTool（在 ALS 上下文中注入 Authorization 头）
    M-->>S: 结果或错误
    S->>G: succeeded / failed（含耗时、脱敏参数）
    S-->>U: 结果或结构化错误
  end
```

### Interface Contracts

| 接口 / 模式 | 消费方 | 规范来源 | 契约要点 | 兼容性 | 验证 |
|---|---|---|---|---|---|
| `/api/v1` 开发者 API / evolution | 官方 CLI v0.0.13、自动化脚本、e2e | `upstream/anything-llm/server/swagger/openapi.json` 与各路由的 `#swagger` 注释（U5） | 身份来自 key；401（未绑定、用户已停用、legacy 未确认）、403（未知或已吊销的 key，或 admin 级路由）、404（非成员）；可选的 `model` 字段（U12） | 多用户模式下属于破坏性变更：存量 key 默认停用，经管理员确认后恢复（见 Compatibility）；单用户模式不变；`model` 字段只增不改 | 路由清单 jest 测试；`yarn swagger` 后对比 diff；e2e 矩阵 |
| Agent WebSocket 握手 / evolution | Web 前端 | `server/endpoints/agentWebsocket.js` 与前端创建连接处（U15） | 握手携带 JWT，用户须与 invocation 一致 | 前端与后端同步升级 | e2e |
| 用户 API Key 自助接口 / greenfield | Web 前端 | 新路由，在 U6 写入 swagger 注释 | 列出（只显示前缀）、创建（secret 只返回一次）、吊销 | 新增 | jest + e2e |
| 引用 source 结构 / evolution | Web 前端、`/v1` 客户端 | `server/utils/chats/*` 的 sources 生成处（U8、U10） | 新增 `docId`、`page`、`chunkStart`、`chunkEnd`、`deleted`；`url` 去掉 `file://` 路径 | 字段只增；旧数据缺少新字段时按旧方式展示 | jest + e2e |
| 文档内容 / 原件接口 / greenfield | Web 引用弹窗、`/v1` 客户端 | 新路由（U11） | 成员 + 活动文档才可访问，统一 404；原件以 attachment 返回并带 nosniff | 新增 | jest + e2e |
| 索引任务接口 / greenfield | 管理端文档管理器 | 新路由（U7） | 任务列表（成员看不到错误详情）、重试（仅管理员）、替换 | 新增 | jest + e2e |
| MCP 服务器配置块 / evolution | hypervisor | `storage/plugins/anythingllm_mcp_servers.json` 的 `anythingllm` 块（U14、U15） | `credential`、`readOnlyTools` 两项 | 只增；缺省时保持上游行为 | jest |
| 凭证与调用记录接口 / greenfield | Web 前端 | 新路由（U14、U15） | 凭证只写；调用记录按角色可见 | 新增 | jest + e2e |
| Mock 服务契约 / greenfield | anythingllm、e2e | `services/mock-llm/README.md`、`services/mock-mcp/README.md`（U2、U13） | OpenAI 兼容子集、MCP 工具，以及受测试令牌保护的检查接口 | 仅用于测试与演示 | 各服务自带的 `node --test` |

### Assumptions

- 部门可见范围等于"所属工作区的成员"。一份文档要对两个部门可见，就分别嵌入两个工作区。来源：需求只给出部门粒度。若需求方要求部门内做细分，此假设失效。
- 多用户模式下，升级前的旧 key 默认停用：管理员确认归属后才能重新启用，否则需要为员工重发绑定本人的 key。来源：R4。若存在必须无缝保留的存量集成，此假设失效。
- 管理员可以访问所有部门的工作区（沿用上游 admin 语义），部门隔离只约束普通员工。若需求方要求管理员也受部门限制，此假设失效。
- R16 与 F7（员工自助管理 key 与工具凭证）是由 R4、R11 推导出的使能流程，未经用户逐条确认。
- 模型白名单为空时只允许默认模型；白名单非空时，默认模型必须在其中。
- 删除策略采用"读取时墓碑化 + 异步改写已存引用"，已生成的回答正文不改写。来源：R8 要求的"明确策略"由实现方定义。若需求方要求同时清除回答正文，此假设失效。
- 自动重试上限 3 次，退避 10 秒到 60 秒。员工可以经接口查询本部门的任务状态（不提供员工侧界面），只有管理员能看到错误详情并发起重试。
- 工具授权粒度为"部门 → MCP 服务"；凭证粒度为"用户 → MCP 服务"。CLI 与 `/v1` 遇到非只读工具一律拒绝，并提示到 Web 确认。
- 工具凭证由用户本人在个人设置中录入，演示数据由播种脚本以用户身份录入；管理员只能看到每个用户是否已配置。
- "两个可配置模型端点"由两个不同的 provider（`generic-openai` 与 `litellm`）各指向一个 mock 来满足。
- 演示用的 PDF 使用支持中文的字体生成；如果 pdf-parse 提取中文失败，退回为英文 PDF 加中文 TXT 的组合（U3 中确认）。
- 运行与验证都只在 arm64（Colima VZ）上进行，不验证 amd64。

### Evidence & Limitations

- 直接证据（固定 SHA `b0144700`，均已在源码中逐条核对）：
  - `validApiKey` 只比对明文 secret，不设置用户（`server/utils/middleware/validApiKey.js:4-25`）。
  - `api_keys` 表只有 `createdBy`，没有外键（`server/prisma/schema.prisma`）。
  - `/v1` 共有 70 个路由，分布在 10 个子路由文件中。
  - `/v1/workspace/*` 一律使用 `Workspace.get` 取工作区，不经过成员校验。
  - `workspace_documents.docId` 唯一，所以同一文档在不同工作区有不同的 docId。
  - LanceDB 写入时剔除了 `docId`（`server/utils/vectorDbProviders/lance/index.js:332`）。
  - `fillSourceWindow` 会从历史 sources 回填文本（`server/utils/helpers/chat/index.js:443-503`）。
  - `removeDocuments` 分两步、没有事务，也不清理缓存（`server/models/documents.js`）。
  - Agent WebSocket 握手不鉴权（`server/endpoints/agentWebsocket.js:29`）。
  - `SIG_KEY`/`SIG_SALT` 未设置时会自动生成（`server/utils/EncryptionManager/index.js:28-48`）。
  - `memories` 支持 `global` 作用域（`server/models/memory.js`）。
  - i18n 校验要求所有语言的键结构一致（`frontend/src/locales/verifyTranslations.mjs`）。
- 参考性输入：本次规划派发了 10 个调研子代理（七个代码切片、外部实践、agent-native、流程分析）。上面所有承重结论都已回到源码复核；子代理卷宗本身不作为最终依据。
- 外部证据：
  - 上游 #6661 与 PR #7227 的状态查询于 2026-11-27，均未合入。
  - MCP 规范（2025-06-18）声明工具 annotations 是不可信提示。此条影响 KTD10 中"用服务端白名单判定只读"的选择。
- 局限：
  - 规划期全部为静态阅读，没有构建或运行；上游 jest 基线未知（由 U1 建立）。
  - onnxruntime-node、sharp、prisma 5.3.1 引擎在 Node 24 + arm64 下能否安装，尚未实测（U1 验证）。

### Implementation Scope Boundaries

以下项考虑过，本次不实现：

- 在服务端禁止创建 manager 角色。管理员是受信方，MVP 不创建 manager 即可，在部署说明中写明。如果出现非受信管理员这一需求，再重新评估。
- 给 `/v1/system/env-dump` 加鉴权。它没有输入也没有输出，上游已声明不属于漏洞。
- 在 LanceDB 中加 ACL 列做文档级预过滤。部门级隔离由 namespace 保证；只有在需要文档级 ACL 时才重新评估。
- 用 Redis 等外部队列执行索引任务。单节点 MVP 用进程内 worker 已经足够；如果需要多实例部署，再重新评估。

### Deferred to Implementation

以下问题必须到执行阶段才能回答，计划中不预设答案：

- 原生依赖（onnxruntime-node、sharp、prisma 5.3.1 引擎）在 Node 24 + arm64 下能否安装。在 U1 中确定；若 native 嵌入器不可用，就只用 generic-openai 的 mock 嵌入。
- LanceDB 在当前版本下，`vectorSearch` 能否对 `docId` 列做 `where` 预过滤。在 U8 中确定；不行就改为扩大召回数量后再过滤。
- 切分器对空白的处理是否会导致偏移漂移。在 U10 中用逐 chunk 的回切测试确定。
- fpdf2 生成的中文 PDF 能否被 pdf-parse 正确提取。在 U3 中确定；不行就按 Assumptions 中的方式退回。
- `litellm` provider 对 mock 的具体接口要求。在 U3 中确定。
- 多个迁移的时间戳顺序，以及 Prisma 的 drift 检查。每次新增迁移时，都在 U3 数据库的副本上执行 `migrate deploy` 验证。
- agent 确认超时的上游实现细节（超时时长、超时后 agent 的行为）。在 U15 中读取实现后对接；审计中单独记为"确认超时"。

### Sequencing

| Phase | 单元 | 说明 |
|---|---|---|
| A 基线 | U1、U2、U3 | U2 可与 U1 并行；U3 复现上游，并固定缺口的红测 |
| B 真实缺口 | U4 → U5 → U6 | 完成后立即导出独立 patch（KTD16） |
| C 索引生命周期 | U7 → U8 → U9 | |
| D 引用定位 | U10 → U11 | U11 还依赖 U5 |
| E 多模型 | U12 | 依赖 U3、U5，可与 C、D 并行开发，但数据库迁移按顺序合入 |
| F 工具调用 | U13 → U14 → U15 | U13 可与 A 并行 |
| G 交付 | U16 → U17 | |

### System-Wide Impact

- 前端：in-scope。范围包括文档管理器、聊天中的模型选择与引用、工具状态卡、调用记录页、个人设置（API Key 与工具凭证），以及工作区设置（模型与工具白名单）。
- 后端与 API 契约：in-scope。包括 `/v1` 访问分级、新增 Web 接口、sources 结构扩展和 swagger 再生成。
- 数据：in-scope。五次增量迁移，依次为：U4 的 `api_keys` 字段，U7 的 `document_index_jobs` 表，U12 的工作区 `allowedModels`，U14 的 `user_mcp_credentials` 表加工作区 `allowedMcpServers`，U15 的 `tool_call_logs` 表。Prisma 不支持回滚迁移，所以每次 `migrate deploy` 之前先备份 SQLite 存储卷；需要回退时，同时恢复备份和对应版本的镜像。
- 运维：in-scope。新增 compose 应用栈和固定密钥；索引 worker 随 server 进程启动，失败状态可以通过接口和日志观测。
- Agent 与工具：in-scope。Web 和 `/v1` 两条 agent 路径共用同一套授权、凭证注入、确认和审计逻辑；CLI 与 `/v1` 在非只读工具上的行为一致（都拒绝）。
- Embed 挂件、浏览器扩展、移动端伴侣应用：out-of-scope。部署中不配置这些功能。Embed 配置只能由管理员创建，浏览器扩展 key 上游已绑定用户且仅限 admin/manager，因此不构成 default 用户的跨部门面。启用其中任何一项都需要重新做威胁评估，这一点写入威胁模型文档。
- 行为变化（需要写入贡献记录）：
  - `/v1` 聊天开始记录 `user_id`，`dailyMessageLimit` 因此对 API 请求生效。
  - thread 归属于 key 的所有者。
  - 嵌入接口改为立即返回任务。
  - 引用里不再出现 `file://` 路径。

### Risks & Dependencies

| 风险 | 缓解措施 | 负责单元 |
|---|---|---|
| 上游原生依赖在 Node 24 + arm64 下安装失败 | U1 最先验证。native 嵌入器失败不影响主流程（改用 generic-openai mock 嵌入）；镜像构建失败则停止，回到 ADR 的翻转条件 | U1、U3 |
| 构建时内存超出 4.8 GiB（没有 swap） | 前端构建与 server 依赖安装串行执行，并限制 `NODE_OPTIONS`；构建时不运行应用栈 | U3 |
| `/v1` 收口时漏掉路由 | 路由清单测试、e2e 矩阵、默认拒绝 | U5 |
| 共享 MCP 客户端导致凭证串到别的用户 | 只在 ALS 上下文内注入；用并发交错测试验证；mock MCP 只记录凭证指纹 | U14 |
| mock 模型与上游 agent 的工具调用协议不匹配，工具流程跑不起来 | mock 同时实现流式与非流式的 `tool_calls`（KTD13）；U14 用上游真实的 agent provider 对接 mock 跑通一次工具调用，作为门禁 | U2、U14 |
| `litellm` provider 对 mock 端点有额外的接口要求 | U3 起栈后立即用模型 B 做一次聊天冒烟；不兼容时按需补齐 mock 接口，provider 代码不改 | U2、U3 |
| 新列写入 LanceDB 旧表的行为未经验证 | 全新安装没有这个问题；对已有部署，在贡献记录中注明需要重新嵌入 | U8、U10 |
| i18n 需要同步 29 个语言文件 | 用同步脚本统一补齐，并以 `translations:verify` 作为门禁 | U6、U9、U11、U12、U14、U15 |
| 上游后续频繁改动 `server/endpoints/api` 与 `models` | 真实缺口单独打包成 patch；在贡献记录中列出冲突热点 | U6、U17 |

---

## Output Structure

```text
upstream/anything-llm/        原样导入的上游 + 本项目修改
upstream/UPSTREAM.md          固定版本记录与复核方式
services/mock-llm/            OpenAI 兼容 mock（两个实例）
services/mock-mcp/            只读工单工具 MCP mock
cli/                          官方 CLI 的构建脚本与运行包装
demo/                         播种脚本与演示文档
tests/e2e/                    黑盒验收套件（node:test）
env/                          隔离环境、应用栈 compose、运维脚本
scripts/                      导出 patch、i18n 同步
patches/                      相对固定 SHA 的补丁
docs/architecture/            ADR、架构、一致性策略、威胁模型
docs/validation/              复现与验收证据
docs/plans/                   本计划
README.md、docs/startup.md、docs/demo.md、docs/testing.md、docs/contributions.md
```

---

## Implementation Units

| U-ID | 标题 | 主要文件 | 依赖 |
|---|---|---|---|
| U1 | 上游导入与 Node 24 开发环境 | `upstream/`、`env/devbox/Dockerfile`、`env/compose.yml` | — |
| U2 | Mock 模型服务 | `services/mock-llm/` | — |
| U3 | 应用栈编排、上游复现与基线红测 | `env/compose.app.yml`、`demo/`、`cli/`、`tests/e2e/` | U1、U2 |
| U4 | API Key 绑定用户：数据层与中间件 | `server/prisma/`、`server/models/apiKeys.js`、`server/utils/middleware/validApiKey.js` | U3 |
| U5 | `/v1` 全路由访问分级与身份传递 | `server/endpoints/api/*`、`server/utils/middleware/apiAccess.js` | U4 |
| U6 | API Key 管理界面、自助发放与上游打包 | `server/endpoints/userApiKeys.js`、前端 ApiKeys 与 AccountModal | U5 |
| U7 | 后台索引任务表与 worker | `server/models/documentIndexJob.js`、`server/utils/DocumentIndexWorker/` | U3 |
| U8 | 删除/更新一致性与历史引用墓碑 | `server/utils/vectorDbProviders/lance/index.js`、`server/models/documents.js`、`server/utils/helpers/chat/` | U7 |
| U9 | 索引进度与文档状态界面 | 前端文档管理器、`EmbeddingProgressContext.jsx` | U7、U8 |
| U10 | 原文保留与页码/偏移元数据 | `collector/processSingleFile/`、`server/utils/TextSplitter/` | U8 |
| U11 | 引用详情、原文定位与下载 | `server/utils/documentAccess.js`、前端 Citation | U5、U10 |
| U12 | 两个模型端点与工作区模型白名单 | `server/utils/helpers/modelSelection.js`、前端模型选择器 | U3、U5 |
| U13 | Mock MCP 服务 | `services/mock-mcp/` | — |
| U14 | MCP 每用户凭证与部门工具授权 | `server/models/userMcpCredential.js`、`server/utils/MCP/` | U5、U13 |
| U15 | MCP 写操作确认、调用审计与工具界面 | `server/models/toolCallLog.js`、前端工具状态与调用记录页 | U14 |
| U16 | 演示数据与端到端验收 | `demo/seed.mjs`、`tests/e2e/90-acceptance-matrix.test.mjs` | U5–U15 |
| U17 | 启动、演示、架构、测试口径与贡献记录文档 | `README.md`、`docs/` | U16 |

（上表中 `server/`、`collector/`、`frontend/` 均位于 `upstream/anything-llm/` 之下。）

### U1. 上游导入与 Node 24 开发环境

**Goal:** 把固定 SHA 的 AnythingLLM 原样纳入 `upstream/anything-llm/`；devbox 升级到 Node 24；在容器内完成依赖安装和 Prisma 准备，并记录上游测试基线。

**Requirements:** R1, R2

**Dependencies:** 无

**Files:**
- `upstream/anything-llm/**`（导入）
- `upstream/UPSTREAM.md`
- `env/devbox/Dockerfile`
- `env/compose.yml`
- `env/README.md`
- `scripts/export-patches.sh`
- `docs/validation/baseline-upstream-tests.md`
- `.gitignore`

**Approach:**
1. 从调研 clone 中执行 `git archive b01447009150507ae0cfd1304e3492fcaf2a92d8` 导入代码（KTD1）。`UPSTREAM.md` 记录 SHA、版本距离（v1.20.0+32）、导入日期，以及用于复核的命令（重新拉取该 SHA 并做 diff）。
2. devbox 的 `CKB_NODE_MAJOR` 改为 24，与上游 `.nvmrc` 的 v24.22.2 对齐。根目录、server、collector、frontend 四处的 `node_modules` 改用 `ckb_*` 命名卷，避免写入主机工作树。
3. 在 devbox 中执行上游的安装流程：`setup:envs`、三处 `yarn install`、`prisma:setup`。如有原生依赖安装失败，记录具体的包和错误。
4. 运行上游的 `yarn test` 与 `yarn lint:ci`，按套件记录通过与失败情况，作为之后"不回退"的基线。
5. `scripts/export-patches.sh` 从纯净 SHA 到当前 `upstream/anything-llm/` 的差异生成 `patches/*.patch`，可以按目录范围导出。

**Execution note:** 这是环境与导入类工作，用安装和测试的运行证据来证明完成，不新增单元测试。

**Patterns to follow:** 上游 `package.json` 中的 `setup`、`prisma:setup`、`test`、`lint:ci` 脚本，以及 `.github/workflows/run-tests.yaml` 的执行顺序。

**Test scenarios:**
- Test expectation: none -- 环境与导入单元；证据是基线记录（安装结果或已记录的失败、jest 与 lint 的基线计数）。

**Verification:**
- `UPSTREAM.md` 中记录的 SHA 与导入内容一致。
- jest 与 lint 的基线已写入 `docs/validation/baseline-upstream-tests.md`。
- `env/bin/verify-isolation` 通过，主机工作树中没有 `node_modules`。

### U2. Mock 模型服务

**Goal:** 提供两个 OpenAI 兼容的 mock 端点和确定性的嵌入接口，供复现、演示和测试使用；同时能查看模型实际收到的上下文，并能注入故障。

**Requirements:** R9, R15, R6, R7

**Dependencies:** 无

**Files:**
- `services/mock-llm/server.mjs`
- `services/mock-llm/embeddings.mjs`
- `services/mock-llm/Dockerfile`
- `services/mock-llm/README.md`
- `services/mock-llm/test/mock-llm.test.mjs`

**Approach:**
- 按 KTD13 实现。实例名、模型列表、端口和测试令牌都由环境变量配置，同一份镜像启动为 a、b 两个实例。
- 嵌入的分词规则：中文按二元组切分，拉丁文字按单词切分；用哈希技巧映射到固定维度，再做 L2 归一化。
- `/__log` 用有界环形缓冲保存最近的请求，支持按 `contains` 过滤。
- `/__faults` 可设置 `failNext` 与 `delayMs`，分别作用于嵌入接口或聊天接口。
- 工具调用按 KTD13 的规则模拟。触发词到工具名的映射可以配置，匹配时按工具名后缀进行，因为上游会给 MCP 工具加服务名前缀。

**Patterns to follow:** 上游 `genericOpenAi` provider 与嵌入器调用的请求形状（`server/utils/AiProviders/genericOpenAi/index.js`、`server/utils/EmbeddingEngines/genericOpenAi/index.js`），以及 agent 侧的工具调用解析（`server/utils/agents/aibitat/providers/helpers/tooled.js`）。

**Test scenarios:**
- `/v1/models` 列出配置的模型。
- 非流式聊天返回确定性的内容，并列出消息中出现的暗号。
- 流式聊天按 SSE 分块返回，最后以 `[DONE]` 结束。
- 相同输入的嵌入向量完全相同；批量请求时顺序保持不变；维度固定；共享词语的文本之间的余弦相似度高于无关文本。
- 设置 `failNext=2` 后，前两次嵌入返回 500，第三次返回 200；设置 `delayMs` 后响应相应延迟。
- 带 nonce 的请求能在 `/__log?contains=nonce` 中查到；不带令牌访问检查接口返回 401。
- 工具调用：请求带有 `tools` 且最后一条消息命中触发词时，非流式返回 `message.tool_calls`，流式按 `delta.tool_calls` 分块返回，且函数名与参数可以被正确拼接还原；没有 `tools` 时退回普通文字回答。
- 带 `role: "tool"` 结果消息的后续请求，返回包含工具结果内容的总结文字，并且不再发起新的工具调用。

**Verification:** 在 devbox 中执行 `node --test services/mock-llm/test` 通过。工具调用协议还要在 U14 中用上游真实的 agent provider 对接 mock 实际跑通，不能只靠 mock 自己的测试。

### U3. 应用栈编排、上游复现与基线红测

**Goal:** 在 ckb VM 中从源码构建并运行未经修改的上游，接上两个 mock 端点，播种两个部门的数据，用 e2e 骨架证明主流程可用；再用失败测试固定"任意 key 可跨部门读取"这个上游缺口。

**Requirements:** R2, R3, R4, R5, R14

**Dependencies:** U1, U2

**Files:**
- `env/compose.app.yml`
- `env/app.env.example`
- `env/bin/app-init`
- `env/bin/app-up`
- `env/bin/app-down`
- `env/bin/app-reset`
- `env/bin/e2e`
- `env/devbox/Dockerfile`（补中文字体，以及生成演示 PDF 所需的 Python venv）
- `cli/build.sh`
- `cli/any`
- `cli/README.md`
- `demo/seed.mjs`
- `demo/make-docs.py`
- `demo/docs/`
- `tests/e2e/lib/client.mjs`
- `tests/e2e/00-smoke.test.mjs`
- `tests/e2e/10-v1-leak-baseline.test.mjs`
- `docs/validation/reproduction.md`

**Approach:**
1. 用 `upstream/anything-llm/docker/Dockerfile` 构建 arm64 镜像；compose 中挂存储卷，只发布 `127.0.0.1:13001`。按 KTD2 和 KTD9 配置环境变量：两个 provider 分别指向两个 mock，嵌入器用 generic-openai 指向 `mock-llm-a`，向量库用 LanceDB。
2. `env/bin/app-init` 一次性生成 `env/app.env`（随机密钥，已加入 gitignore）；`app-reset` 清空应用存储卷后重新播种。
3. `demo/seed.mjs` 通过上游的 HTTP API 幂等地完成播种：启用多用户、创建管理员和 alice/bob、建立研发部与财务部两个工作区及成员关系、为工作区配置聊天模型与 agent 模型（都指向 mock）、上传带唯一暗号的样例文档并嵌入到各自的工作区、关闭 memory。
4. 在 devbox 内用固定版本的 bun（安装在容器内的 npm 前缀下）构建官方 CLI，产出 node 目标的 `dist/index.js`；`cli/any` 负责在 devbox 中、按用户的环境变量运行它（KTD11）。
5. e2e 套件运行在 devbox 中，经 `ckb-net` 访问 `anythingllm:3001` 和各个 mock。
6. 基线红测：用上游原行为下由管理员生成的 key，可以列出两个部门的工作区，可以向另一个部门提问，CLI 也能读取另一个部门。在 `reproduction.md` 中把这几项记为"预期失败"，它们会在 U5 之后转绿。

**Execution note:** 先做冒烟验证：确认容器确实能正常提供服务之后，再写功能测试。

**Patterns to follow:** `docker/docker-compose.yml`、`docker/.env.example`、`docker/docker-entrypoint.sh`；上游接口 `/api/system/enable-multi-user`、`/api/admin/users/new`、`/api/admin/workspaces/new`、`/api/admin/workspaces/:workspaceId/update-users`、`/api/workspace/:slug/upload`、`/api/workspace/:slug/update-embeddings`、`/api/admin/generate-api-key`。

**Test scenarios:**
- 冒烟：`/api/ping` 正常；管理员能登录；alice 在研发部提问后得到带研发部暗号 sources 的回答；`mock-llm-a` 的日志中，prompt 包含研发部 chunk。
- 基线缺口（在上游原代码上预期为红）：用 API key 调 `/api/v1/workspaces` 能列出两个工作区；调 `/api/v1/workspace/<财务部>/chat` 返回财务部内容；CLI 用同一个 key 执行 `prompt -w <财务部>` 成功。
- 隔离：应用栈启动后，`env/bin/verify-isolation` 依然通过（只发布了 13001）。

**Verification:** `reproduction.md` 记录所用命令、版本、镜像 digest、冒烟结果，以及复现出的缺口。

### U4. API Key 绑定用户：数据层与鉴权中间件

**Goal:** 多用户模式下，每个开发者 API Key 都代表一个具体用户；未绑定或用户已停用的 key 一律失效；key 以哈希形式存储，只在创建时展示一次。

**Requirements:** R4, R6（实现 KTD4）

**Dependencies:** U3

**Files:**
- `upstream/anything-llm/server/prisma/schema.prisma`
- `upstream/anything-llm/server/prisma/migrations/<timestamp>_api_key_user_binding/migration.sql`
- `upstream/anything-llm/server/models/apiKeys.js`
- `upstream/anything-llm/server/utils/middleware/validApiKey.js`
- `upstream/anything-llm/server/utils/boot/upgradeLegacyApiKeys.js`
- `upstream/anything-llm/server/utils/boot/index.js`
- `upstream/anything-llm/server/__tests__/utils/middleware/validApiKey.test.js`
- `upstream/anything-llm/server/__tests__/models/apiKeys.test.js`

**Approach:**
- 模型层提供以下方法：
  - 按用户创建 key；
  - 按提交的 secret 查找：只比对哈希；
  - 按用户列出 key；
  - 吊销：用户只能吊销自己的，管理员可吊销任意 key；
  - 管理员确认 legacy key 的归属后解除停用。
- 中间件：单用户模式不变；多用户模式下解析出用户，检查用户是否停用、key 是否处于 legacy 停用，写入 `response.locals.user` 和 `response.locals.apiKey`，并对 `lastUsedAt` 做节流更新。状态码按 KTD4。
- 迁移：新增字段；对 `createdBy` 指向现存用户的旧 key 回填 `userId` 并置 `legacyDisabled`；哈希列设为唯一。
- 启动时的一次性升级（`upgradeLegacyApiKeys`，与上游其他启动步骤放在一起）：遍历仍有明文 secret 的记录，在同一事务内写入 `secretHash` 和 `secretPrefix`，然后清空明文，这样管理员在列表中仍能辨认待确认的 legacy key。可以重复执行，没有明文记录时直接返回。哈希列的唯一索引允许空值（SQLite 的默认行为）。

**Execution note:** 测试先行。先写一条会失败的测试，证明"未绑定用户的 key 被接受，且没有写入用户"。

**Patterns to follow:**
- `server/utils/middleware/validBrowserExtensionApiKey.js` 与 `server/models/browserExtensionApiKey.js`（已经是绑定用户的 key）。
- `server/__tests__/endpoints/api/mcpServers.test.js`（进程内 HTTP 测试夹具）。

**Test scenarios:**
- default 用户的已绑定 key 通过校验，`locals.user` 就是该用户。
- 未绑定的 key 在多用户模式下返回 401，在单用户模式下照常通过。
- 用户被停用后，其 key 返回 401；用户被删除后，key 随之级联删除，再请求返回 403（与未知 key 相同）。
- 新建 key 的明文从不落库；按哈希校验成功。
- 启动升级：数据库中有旧明文 secret 时，启动后全部转为哈希、补齐前缀、明文列清空；重复启动不再改动任何记录。
- 缺少或格式错误的 Authorization 头，维持上游现有的状态码语义。
- 迁移：`createdBy` 是管理员的旧 key 绑定到该管理员并处于 legacy 停用状态，在 `/v1` 上返回 401，管理员确认后恢复可用；`createdBy` 指向已删除用户的 key 保持未绑定，返回 401。

**Verification:**
- jest 通过。
- 在 U3 数据库的副本上执行 `prisma migrate deploy` 成功。

### U5. `/v1` 全路由访问分级与身份传递

**Goal:** 开发者 API 的每个路由都按 key 绑定的用户，执行与 Web 一致的权限。默认员工只能访问自己部门的工作区，以及自己的 thread 和聊天；管理类路由只有管理员能用。

**Requirements:** R4, R6（实现 KTD5）

**Dependencies:** U4

**Files:**
- `upstream/anything-llm/server/utils/middleware/apiAccess.js`
- `upstream/anything-llm/server/endpoints/api/admin/index.js`
- `upstream/anything-llm/server/endpoints/api/auth/index.js`
- `upstream/anything-llm/server/endpoints/api/document/index.js`
- `upstream/anything-llm/server/endpoints/api/embed/index.js`
- `upstream/anything-llm/server/endpoints/api/mcpServers/index.js`
- `upstream/anything-llm/server/endpoints/api/openai/index.js`
- `upstream/anything-llm/server/endpoints/api/system/index.js`
- `upstream/anything-llm/server/endpoints/api/userManagement/index.js`
- `upstream/anything-llm/server/endpoints/api/workspace/index.js`
- `upstream/anything-llm/server/endpoints/api/workspaceThread/index.js`
- `upstream/anything-llm/server/models/workspace.js`
- `upstream/anything-llm/server/utils/chats/apiChatHandler.js`
- `upstream/anything-llm/server/utils/chats/openaiCompatible.js`
- `upstream/anything-llm/server/swagger/openapi.json`
- `upstream/anything-llm/server/__tests__/endpoints/api/routeAccessInventory.test.js`
- `upstream/anything-llm/server/__tests__/endpoints/api/workspaceAccess.test.js`
- `tests/e2e/20-v1-access.test.mjs`
- `tests/e2e/21-cli-parity.test.mjs`

**Approach:**
- `apiAccess.js` 提供四个访问级别的中间件：
  - `apiAuthenticated`：只要求 key 有效并绑定未停用的用户；
  - `apiAdminOnly`；
  - `apiWorkspaceMember`：经 `getWithUser` 解析出 `response.locals.workspace`；工作区不存在或不属于该用户，统一返回 404；
  - `apiThreadOwner`。
- 每个路由恰好登记一个级别，并在 handler 上附带元数据，供清单测试读取。
- `getWithUser` 补上 user 为 null 时的防御；聊天 handler 改为接收 `response.locals.user`；请求体中的 `userId` 只对管理员生效。
- 列表类接口改用 `whereWithUser`；OpenAI 兼容接口的模型列表也按成员关系过滤。
- 读取 MCP 服务配置时，对 env 和 headers 的值做遮蔽。
- 更新各路由的 `#swagger` 注释，再执行 `yarn swagger` 重新生成。

**Execution note:** 先写路由清单测试，再让 U3 的基线红测转绿。

**Patterns to follow:** Web 端的 `validWorkspaceSlug`、`validWorkspaceAndThreadSlug`、`Workspace.getWithUser`、`Workspace.whereWithUser`，以及 `server/utils/middleware/multiUserProtected.js` 中的 `strictMultiUserRoleValid`。

**Test scenarios:**
- 清单：每个 `/v1` 路由恰好有一个访问级别；新增一个未声明级别的路由，测试即失败。
- Covers AE1。用 alice 的 key：`/api/v1/workspaces` 只返回研发部；访问财务部的 workspace、chat、stream-chat、vector-search 和各个 thread 路由都返回 404；访问研发部返回 200，且 sources 只包含研发部内容。
- alice 的 key 调用 admin、文档、系统设置、用户、embed、MCP 服务写操作返回 403；管理员的 key 调用同样的接口返回 200（用于回归，确认没有误伤）。
- alice 的 key 调用工作区写操作（新建、删除、更新设置、更新嵌入、置顶）返回 403。
- alice 的 key 调用 `/api/v1/auth` 返回 200，官方 CLI 启动时的 key 校验通过。
- 冒名：alice 的 key 在 thread chat 的请求体里传 bob 的 `userId`，记录仍归属 alice；bob 无法经 `/v1` 读取 alice 的 thread。
- OpenAI 兼容接口：模型列表只包含用户所属的工作区；以财务部 slug 作为 model 发起聊天返回 404。
- 多用户模式下，未绑定的旧 key 对四个访问级别的所有路由都返回 401；公开豁免的 `env-dump` 不看 key，清单测试按显式豁免放行它。
- Covers AE3。用 alice 的 key 运行 `cli/any`：对研发部提问成功，回答中含研发部暗号；对财务部提问失败；CLI 列出的工作区与 alice 在 Web 上看到的一致。同一个问题分别经 Web 和 `/v1` 提问，返回的 sources 文档集合相同。
- 在 alice 发起的所有请求中，mock 模型收到的 prompt 都不含财务部暗号。

**Verification:**
- jest 与 e2e 通过。
- swagger 已重新生成，diff 经过审阅。
- U3 的基线红测全部转绿。

### U6. API Key 管理界面、自助发放与上游增量打包

**Goal:** 员工可以在个人设置中自助创建、吊销绑定自己的 key，secret 只显示一次；管理员能看到每个 key 的归属用户并吊销。完成后，把 U4–U6 打包成可提交上游的独立 patch 和 PR 说明。

**Requirements:** R4, R16, R13, R14（实现 KTD4、KTD16）

**Dependencies:** U5

**Files:**
- `upstream/anything-llm/server/endpoints/userApiKeys.js`
- `upstream/anything-llm/server/endpoints/admin.js`
- `upstream/anything-llm/server/index.js`
- `upstream/anything-llm/frontend/src/models/apiKeys.js`
- `upstream/anything-llm/frontend/src/models/admin.js`
- `upstream/anything-llm/frontend/src/pages/GeneralSettings/ApiKeys/index.jsx`
- `upstream/anything-llm/frontend/src/pages/GeneralSettings/ApiKeys/NewApiKeyModal/index.jsx`
- `upstream/anything-llm/frontend/src/pages/GeneralSettings/ApiKeys/ApiKeyRow/index.jsx`
- `upstream/anything-llm/frontend/src/components/UserMenu/AccountModal/index.jsx`
- `upstream/anything-llm/frontend/src/locales/**/common.js`
- `scripts/i18n-sync.mjs`
- `upstream/anything-llm/server/__tests__/endpoints/userApiKeys.test.js`
- `patches/0001-user-scoped-api-keys.patch`
- `docs/contributions/upstream-pr-user-scoped-api-keys.md`

**Approach:**
- 自助接口：仅多用户模式，任何角色都可用。提供三项操作：列出自己的 key（只显示前缀、名称、创建时间、最近使用时间）；创建（secret 只返回一次）；吊销自己的 key。
- 管理员接口：key 列表显示归属用户，并标出处于 legacy 停用的 key；创建时可以指定目标用户；可以确认 legacy key 的归属后启用它；可以吊销任意 key。
- 前端：
  - 员工的创建与吊销入口放在 AccountModal 的"我的 API Key"分区，因为上游设置页只对管理员开放；管理员视图在 ApiKeys 页面。
  - 创建后用"只显示一次"的弹窗展示 secret 并提供复制。未点击复制就关闭时需要二次确认；复制失败时弹窗保持打开，并把 secret 显示为可手动选择的文本。
  - 吊销前弹出确认，并说明使用该 key 的 CLI 会立即失效。
  - 任何列表都不显示完整 secret。
- i18n 按 KTD14 处理。
- 本单元通过后，按 KTD16 相对固定 SHA 导出 patch，并撰写 PR 说明：问题、设计、兼容性与迁移、测试、截图。

**Patterns to follow:** 现有的 ApiKeys 页面与 `NewApiKeyModal`、`AccountModal`、`frontend/src/components/lib/Modal`、`models/admin.js`。

**Test scenarios:**
- 用户创建 key：响应中只出现一次 secret；之后的列表只显示前缀；用该 key 调 `/api/v1` 时身份就是该用户。
- 用户吊销自己的 key 后，立即返回 403（与未知 key 相同）；用户不能吊销他人的 key（返回 404）。
- 管理员的列表显示归属用户；管理员吊销 alice 的 key 后，该 key 返回 403。
- 管理员把 legacy key 改绑到另一个用户后再启用，该 key 以新用户身份工作，改绑写入事件日志。
- default 用户访问管理员的 key 接口返回 403。
- 管理员确认一个 legacy key 的归属后，该 key 以归属用户的身份恢复可用；确认之前返回 401。
- UI 运行验证：alice 在个人设置中创建 key，复制一次之后，列表里只显示遮蔽后的值；未复制就关闭弹窗时出现二次确认；吊销前出现确认对话框。
- `yarn translations:verify` 通过。

**Verification:**
- jest、翻译校验和 UI 验证全部通过。
- 导出的 patch 能干净地应用到固定 SHA 的纯净副本上，并且在那里 U4–U6 的 jest 测试通过。

### U7. 后台索引任务表与 worker

**Goal:** 文档加入部门后接口立即返回，由后台 worker 持久化地执行嵌入。支持有上限的自动重试、手动重试和重启恢复，任务状态可查询。

**Requirements:** R7, R13（实现 KTD6）

**Dependencies:** U3

**Files:**
- `upstream/anything-llm/server/prisma/schema.prisma`
- `upstream/anything-llm/server/prisma/migrations/<timestamp>_document_index_jobs/migration.sql`
- `upstream/anything-llm/server/models/documentIndexJob.js`
- `upstream/anything-llm/server/utils/DocumentIndexWorker/index.js`
- `upstream/anything-llm/server/models/documents.js`
- `upstream/anything-llm/server/endpoints/workspaces.js`
- `upstream/anything-llm/server/endpoints/api/workspace/index.js`
- `upstream/anything-llm/server/endpoints/api/document/index.js`
- `upstream/anything-llm/server/utils/boot/index.js`
- `upstream/anything-llm/server/__tests__/models/documentIndexJob.test.js`
- `upstream/anything-llm/server/__tests__/utils/DocumentIndexWorker/index.test.js`
- `tests/e2e/30-indexing.test.mjs`
- `tests/e2e/restart-recovery.sh`

**Approach:**
- 状态迁移都用条件更新完成。领取任务时，只有"`queued` 且 `nextRunAt` 不晚于当前时间"的任务才会被置为 `processing` 并写入 `lockedAt`。
- worker 平时按固定间隔轮询，有新任务入队时立即唤醒。
- 失败分类：嵌入调用失败和网络错误可以重试；源文件缺失不可重试。
- 状态接口按工作区返回：管理员看全部任务；成员看本工作区的任务，但看不到错误详情。重试接口仅限管理员。
- `emitProgress` 事件照常发给 SSE 的消费方，但任务表才是唯一的事实来源。

**Execution note:** 状态机测试先行，覆盖领取、带退避的重试、上限、启动时恢复、单次尝试超时、处理中取消。

**Patterns to follow:**
- `server/models/documentSyncQueue.js`；
- `server/models/scheduledJobRun.js` 中的 `failOrphanedRuns`；
- `server/utils/EmbeddingWorkerManager.js` 中的进度事件；
- `server/jobs/sync-watched-documents.js`。

**Test scenarios:**
- 入队后接口立即返回任务 id；任务最终变为 `succeeded`，创建了 `workspace_documents` 记录，chunk 可以被检索到。
- Covers AE6。嵌入故障 `failNext=2` 时，`attempts=3` 并最终成功；`failNext=5` 时任务失败并记录 `lastError`；清除故障后由管理员重试，任务成功。
- 同一个"工作区 + 文档"已有活动任务时再次入队，不会产生第二个任务。
- 不可重试的失败（源 JSON 缺失）立即标为失败，不进行重试。
- 启动恢复：遗留在 `processing` 的任务在启动时重新入队。
- 单次尝试超时：注入延迟使嵌入超过硬超时，本次尝试按可重试失败处理，队列中后续任务继续执行。
- 处理中取消：嵌入进行中删除该文档，worker 放弃写入 `workspace_documents`，任务记为 `cancelled`，随后的 `purge` 清理已写入的向量，文档不会重新出现在检索中。
- 重启恢复（e2e 脚本）：让嵌入变慢，在任务执行中途重启容器，任务在重启后完成，并且没有重复或孤儿 chunk（重启后先按 `targetDocId` 清理再重新嵌入）。
- worker 正在嵌入时并发发生删除请求：删除立即生效；`purge` 与嵌入串行执行，最终状态一致。
- 成员调用状态接口时看不到 `lastError`；非成员调用返回 404。

**Verification:**
- jest 与 e2e 通过。
- 任务状态在刷新页面和重启服务后依然保留。

### U8. 删除/更新一致性与历史引用墓碑

**Goal:** 删除或更新文档后，检索、模型上下文回填、历史引用和导出都立即反映新状态；物理清理失败可以重试，缓存不留残余。

**Requirements:** R8, R6（实现 KTD7）

**Dependencies:** U7

**Files:**
- `upstream/anything-llm/server/utils/vectorDbProviders/lance/index.js`
- `upstream/anything-llm/server/models/documents.js`
- `upstream/anything-llm/server/utils/files/purgeDocument.js`
- `upstream/anything-llm/server/utils/files/index.js`
- `upstream/anything-llm/server/utils/helpers/chat/index.js`
- `upstream/anything-llm/server/utils/helpers/chat/sources.js`
- `upstream/anything-llm/server/utils/helpers/chat/responses.js`
- `upstream/anything-llm/server/utils/chats/stream.js`
- `upstream/anything-llm/server/utils/chats/apiChatHandler.js`
- `upstream/anything-llm/server/utils/chats/openaiCompatible.js`
- `upstream/anything-llm/server/models/workspaceChats.js`
- `upstream/anything-llm/server/endpoints/workspaces.js`
- `upstream/anything-llm/server/endpoints/workspaceThreads.js`
- `upstream/anything-llm/server/endpoints/api/workspace/index.js`
- `upstream/anything-llm/server/endpoints/api/workspaceThread/index.js`
- `upstream/anything-llm/server/utils/DocumentIndexWorker/index.js`
- `upstream/anything-llm/server/__tests__/utils/helpers/chat/sources.test.js`
- `upstream/anything-llm/server/__tests__/utils/helpers/chat/index.test.js`
- `upstream/anything-llm/server/__tests__/models/documents.lifecycle.test.js`
- `tests/e2e/31-update-delete.test.mjs`
- `docs/architecture/consistency-policy.md`

**Approach:**
- 按 KTD7 实现。lance 在两条写入路径（新嵌入、复用缓存）上都给行写入 `docId`，缓存中不保存 `docId`。
- 检索时，从 SQLite 读取该工作区的活动 docId 集合进行过滤。
- 新增一个共用的 sources 解析函数（`sources.js`）：每条历史读取路径都调用它，把非活动文档替换为墓碑；`fillSourceWindow` 直接跳过墓碑。
- 删除、替换、清理三类动作的顺序见"替换与删除时序"图。

**Execution note:** 先写失败测试，复现两件事：`fillSourceWindow` 把已删除文档的片段回填进模型；历史接口返回已删除文档的文本。

**Patterns to follow:** 现有的 `Document.removeDocuments`、`purgeDocument`、`DocumentVectors`、`server/jobs/sync-watched-documents.js` 中的 `reembedDocument`，以及 `server/__tests__/utils/helpers/chat/index.test.js`。

**Test scenarios:**
- Covers AE2。用 v2 替换 v1：切换之前回答引用的是 v1；任务成功后，询问 v2 独有暗号能命中 v2，询问 v1 独有暗号不再被检索到；mock 模型收到的 prompt 中不含 v1 文本。
- 替换失败（注入故障）时，v1 继续对外服务，任务显示为失败。
- 从部门移除文档后，同一请求结束时检索就已不再命中；`purge` 任务随后删除向量；强制让向量删除失败时，任务按退避重试并最终完成。
- 历史引用：之前回答的 sources 在 Web 历史、thread 历史、`/v1` 聊天记录和导出中，都变成墓碑（只有标题和"已删除"标记，没有文本）。
- `fillSourceWindow` 永远不回填墓碑或非活动文档的 source（用含已删除文档的历史做单元测试）。
- 向量缓存：最后一个引用该文档路径的工作区移除后，缓存文件被删除；仍有其他工作区在用时，缓存保留。
- 从文档库删除后，JSON、缓存和向量都被清除，所有工作区中的相关引用都变为墓碑（原件的清除在 U10 中验证）。
- 改写已存引用的任务执行后，数据库中该 docId 对应的 sources 不再含 chunk 文本。

**Verification:**
- jest 与 e2e 通过。
- `consistency-policy.md` 与实际实现的行为一致。

### U9. 索引进度与文档状态界面

**Goal:** 管理员在文档管理器中看到持久化的索引状态（排队、处理中、成功、失败及原因、重试次数），可以重试失败的任务，也可以上传新版本替换文档；刷新或重启后状态仍在。

**Requirements:** R7, R8, R13（实现 KTD14）

**Dependencies:** U7, U8

**Files:**
- `upstream/anything-llm/frontend/src/EmbeddingProgressContext.jsx`
- `upstream/anything-llm/frontend/src/components/Modals/ManageWorkspace/Documents/index.jsx`
- `upstream/anything-llm/frontend/src/components/Modals/ManageWorkspace/Documents/WorkspaceDirectory/index.jsx`
- `upstream/anything-llm/frontend/src/components/Modals/ManageWorkspace/Documents/WorkspaceDirectory/WorkspaceFileRow/index.jsx`
- `upstream/anything-llm/frontend/src/models/workspace.js`
- `upstream/anything-llm/frontend/src/locales/**/common.js`

**Approach:**
- 状态矩阵与展示方式：
  - 排队：显示标记；
  - 处理中：显示来自 SSE 的进度；
  - 成功；
  - 失败：行内显示简短原因，并提供可以用键盘打开的"查看详情"和重试按钮；
  - 重试中：显示"第 n/3 次"；
  - 已取消：因删除而取消的任务不渲染行；因被新的替换任务取代而取消的任务不显示标记，只呈现新任务的状态。
- 打开时先从状态接口加载初始状态，之后用 SSE 实时更新；只要还有活动任务，就每 5 秒轮询一次作为兜底。
- 重试按钮在任务处理期间禁用；"替换"操作打开文件选择器，选中后入队 replace 任务。
- 按钮都有可读的标签，状态变化通过文字表达，不只依赖颜色；状态变化同时写入 aria-live 区域（KTD14）。
- 列表把任务表与 `workspace_documents` 合并渲染：还没有文档记录的任务，显示为带状态标记的临时行；替换任务显示在原文档行内的"新版本"副标签上（排队、处理中、失败与重试），同时保留旧版本的"有效"状态。

**Patterns to follow:** `EmbeddingProgressContext.jsx` 中的 SSE 消费方式、`WorkspaceFileRow` 的现有布局、`frontend/src/models/workspace.js` 的请求写法。

**Test scenarios:**
- Test expectation: 上游前端没有测试框架，改为以下 UI 运行验证：
  1. 上传后依次看到"排队 → 处理中 → 成功"；
  2. 注入 `failNext=5` 时显示失败原因和重试按钮，重试后成功；
  3. 处理过程中刷新页面，状态保持不变；
  4. 替换完成后显示新版本；
  5. 替换失败时，原文档行保持"有效"，副标签显示失败原因与重试；
  6. 失败原因可以只用键盘打开。
  另需通过 `yarn lint:ci` 和 `yarn translations:verify`。

**Verification:** agent-browser 截图保存到 `docs/validation/ui/`。

### U10. 原文保留与页码/偏移元数据

**Goal:** 上传的原文件被安全保留；PDF 的每个 chunk 都带页码，所有 chunk 都带它在正文中的字符偏移；引用携带 docId、页码和偏移，不再暴露服务器路径。

**Requirements:** R6, R10（实现 KTD8）

**Dependencies:** U8

**Files:**
- `upstream/anything-llm/collector/processSingleFile/index.js`
- `upstream/anything-llm/collector/processSingleFile/convert/asPDF/index.js`
- `upstream/anything-llm/collector/processSingleFile/convert/asTxt.js`
- `upstream/anything-llm/collector/utils/files/index.js`
- `upstream/anything-llm/server/utils/TextSplitter/index.js`
- `upstream/anything-llm/server/utils/vectorDbProviders/lance/index.js`
- `upstream/anything-llm/server/utils/helpers/chat/responses.js`
- `upstream/anything-llm/server/utils/files/purgeDocument.js`
- `upstream/anything-llm/collector/__tests__/processSingleFile/asPDF.test.js`
- `upstream/anything-llm/collector/__tests__/processSingleFile/originals.test.js`
- `upstream/anything-llm/server/__tests__/utils/TextSplitter/offsets.test.js`

**Approach:**
- 原件保存到 `STORAGE_DIR/originals/<文档 uuid>.<扩展名>`，文档 JSON 中记录相对路径；写入时用 `isWithin` 校验路径，文件大小沿用上游的上传上限。
- PDF loader 收集每一页的文本，拼接时同时记录每页的起始偏移。
- 切分器的偏移模式只针对正文计算 chunk 的起止位置，不计入 header 前缀；一个 chunk 的页码取"起始偏移不大于该 chunk 起点的最后一页"。
- lance 行新增 `page`、`chunkStart`、`chunkEnd` 三列，sources 原样透出；同时清理 `url` 中的 `file://` 路径。

**Patterns to follow:** `collector/processSingleFile/convert/asPDF/PDFLoader/index.js` 中的逐页数据、`server/utils/files/isWithin` 的路径校验、`collector/__tests__/utils` 的测试写法。

**Test scenarios:**
- 一份 3 页的 PDF：每个 chunk 的页码正确；跨页的 chunk 取起始页。
- TXT 的 chunk：按偏移从正文中切出来的文本，与 chunk 正文完全一致。
- header 前缀不计入偏移。
- 原件被保留并且可以读取；执行清理后原件被删除。
- 含 `../` 的文件名被拒绝。
- sources 中不再出现 `file://` 绝对路径。

**Verification:**
- collector 与 server 的 jest 通过。
- e2e 冒烟中，返回的 sources 带有页码。

### U11. 引用详情、原文定位与下载

**Goal:** 员工点击引用后，能看到页码与片段，能打开原文并定位到被引用的位置，能下载原件。对已删除文档或其他部门的文档，一律只得到"已删除 / 无权访问"。

**Requirements:** R6, R10, R13（实现 KTD8、KTD14）

**Dependencies:** U5, U10

**Files:**
- `upstream/anything-llm/server/utils/documentAccess.js`
- `upstream/anything-llm/server/endpoints/workspaces.js`
- `upstream/anything-llm/server/endpoints/api/workspace/index.js`
- `upstream/anything-llm/server/swagger/openapi.json`
- `upstream/anything-llm/server/__tests__/utils/documentAccess.test.js`
- `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/Citation/index.jsx`
- `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/Citation/DocumentViewerModal.jsx`
- `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/SourcesSidebar/index.jsx`
- `upstream/anything-llm/frontend/src/models/workspace.js`
- `upstream/anything-llm/frontend/src/locales/**/common.js`
- `tests/e2e/40-citations.test.mjs`

**Approach:**
- 内容接口返回该页文本窗口和需要高亮的偏移。原件接口以 attachment 方式返回文件并带 `nosniff`；PDF 允许以 blob 形式预览。所有访问失败统一返回 404。
- 前端：
  - 引用按 docId 去重，旧数据没有 docId 时回退为按标题去重，并显示页码；
  - "定位原文"打开查看器弹窗，高亮被引用片段并滚动到可见位置；
  - "下载原件"以 blob 方式下载；PDF 额外提供"在原文中打开"，用 blob URL 加 `#page=N` 定位到对应页；
  - 墓碑状态显示为"已删除 / 无权访问"。
- 查看器状态：加载中显示骨架；请求时文档恰好被删除或成员关系被撤销（返回 404），就地切换为"已删除 / 无权访问"卡；网络错误时提供重试。
- TXT 没有页码，按 `chunkStart` 前后的固定字符窗口展示。chunk 跨页时，窗口覆盖到 `chunkEnd` 所在页，并标注"跨第 N–M 页"。
- "定位原文"是文本视图，适用于所有文档；"在原文中打开"是 PDF 的原生视图，只对 PDF 出现。
- 弹窗遵循 KTD14 的无障碍要求。

**Patterns to follow:** `frontend/src/models/files.js` 中带鉴权头的 blob 下载写法、`frontend/src/components/lib/Modal`、`server/endpoints/agentFileServer.js` 的下载响应头处理。

**Test scenarios:**
- Covers AE5。alice 打开研发部的引用：内容接口返回页文本，高亮偏移与 chunk 一致；原件下载返回文件内容，且带 attachment 与 nosniff 头。
- Covers AE1。alice 经 Web 和 `/v1` 按财务部的 docId 请求，都返回 404，与请求一个不存在的文档没有区别。
- 已删除的文档返回 404，界面显示墓碑。
- 成员关系被移除后，立即返回 404。
- 跨页 chunk 的内容窗口覆盖起止两页，并返回"跨第 N–M 页"的标注；TXT 引用返回字符窗口，不带页码。
- UI 运行验证：引用显示页码；查看器高亮正确；下载可用；查看期间文档被删除时，查看器切换为墓碑卡。

**Verification:** jest、e2e 和 UI 证据都已具备。

### U12. 两个模型端点与工作区模型白名单

**Goal:** 管理员为每个部门配置允许使用的模型（来自两个端点）；员工在聊天中只能从中选择；服务端强制校验。

**Requirements:** R9, R13（实现 KTD9、KTD14）

**Dependencies:** U3, U5

**Files:**
- `upstream/anything-llm/server/prisma/schema.prisma`
- `upstream/anything-llm/server/prisma/migrations/<timestamp>_workspace_allowed_models/migration.sql`
- `upstream/anything-llm/server/models/workspace.js`
- `upstream/anything-llm/server/utils/helpers/modelSelection.js`
- `upstream/anything-llm/server/endpoints/chat.js`
- `upstream/anything-llm/server/endpoints/workspaces.js`
- `upstream/anything-llm/server/utils/chats/stream.js`
- `upstream/anything-llm/server/utils/chats/apiChatHandler.js`
- `upstream/anything-llm/server/endpoints/api/workspace/index.js`
- `upstream/anything-llm/server/endpoints/api/workspaceThread/index.js`
- `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/WorkspaceModelPicker/index.jsx`
- `upstream/anything-llm/frontend/src/pages/WorkspaceSettings/ChatSettings/index.jsx`
- `upstream/anything-llm/frontend/src/models/workspace.js`
- `upstream/anything-llm/frontend/src/locales/**/common.js`
- `upstream/anything-llm/server/__tests__/utils/helpers/modelSelection.test.js`
- `tests/e2e/50-models.test.mjs`
- `env/compose.app.yml`

**Approach:**
- 白名单中的每一项引用一个 provider 加一个 model；校验函数确认 provider 已配置。
- 请求未指定模型时用默认模型；指定了不在白名单内的模型时返回 403，错误中附带当前允许的模型列表（KTD9）。
- 保存白名单时校验默认模型在其中；之后修改工作区默认模型时同样按白名单校验，被拒绝时在 ChatSettings 行内显示错误。白名单为空表示只允许默认模型。
- 管理员的白名单编辑控件：候选项来自两个已配置 provider 的模型列表（复用上游的模型列表接口），校验失败时显示行内错误。
- 用户的选择保存在浏览器的 localStorage 中，按工作区区分；`/v1` 接受可选的 `model` 字段，走同一个校验函数。
- agent 模式继续使用工作区配置的 agent 模型，不在本次选择范围内。

**Patterns to follow:** `server/utils/helpers/index.js` 中的 `getLLMProvider`，工作区的 `chatProvider`/`chatModel` 解析顺序，以及现有的 `WorkspaceModelPicker` 和 `ChatSettings`。

**Test scenarios:**
- Covers AE7。bob 选择不允许的模型时返回 403，工作区设置不变；选择允许的模型 A 时，`mock-llm-a` 记录到请求；研发部用户选择模型 B 时，`mock-llm-b` 记录到请求。
- 不指定模型时使用默认模型；格式错误的 `model` 返回 400。
- 成员可以读取白名单；只有管理员能编辑，default 用户编辑返回 403。
- 管理员移除某个模型后，持有旧选择的员工再次发送时得到 403 和新的允许列表，前端自动回退到默认模型并提示。
- 管理员保存的白名单不包含默认模型时，保存被拒绝；白名单非空时，把默认模型改成白名单外的模型也被拒绝。
- UI（管理员）：白名单编辑控件列出两个端点的模型，校验失败时显示行内错误。
- UI：选择器只列出允许的模型；流式回答期间选择器禁用；只有一个可选模型时显示为只读标签。

**Verification:** jest、e2e 和 UI 证据都已具备。

### U13. Mock MCP 服务（只读工单工具）

**Goal:** 提供一个 mock MCP 服务，通过 streamable HTTP 暴露只读的工单查询工具；它按 bearer 凭证返回对应用户的数据，并记录收到的每次调用。另附一个仅在测试中启用的非只读工具。

**Requirements:** R11, R12, R15

**Dependencies:** 无（在隔离环境中运行）

**Files:**
- `services/mock-mcp/server.mjs`
- `services/mock-mcp/package.json`
- `services/mock-mcp/package-lock.json`
- `services/mock-mcp/Dockerfile`
- `services/mock-mcp/README.md`
- `services/mock-mcp/test/mock-mcp.test.mjs`

**Approach:**
- `ticket_lookup`：设置 `readOnlyHint: true`，返回凭证持有者本人的工单；凭证无效时返回工具错误。
- `ticket_comment`：非只读工具，仅在 `MOCK_MCP_ENABLE_WRITE=1` 时注册。
- 凭证与数据集的对应关系来自配置。
- `/__calls` 是需要测试令牌的检查接口，只记录凭证指纹（哈希前缀）、透传的身份头、工具名和参数，从不记录原文凭证。
- `@modelcontextprotocol/sdk` 的版本钉到与上游 server lock 文件中解析出的版本一致。

**Patterns to follow:** `server/__tests__/utils/MCP/identity.test.js` 中的进程内 MCP 服务夹具。

**Test scenarios:**
- 用有效凭证只能查到本人的工单；换成另一个用户的凭证，查到的是那个用户的工单。
- 不带凭证或凭证无效时返回错误。
- 未启用写工具时，它不出现在工具列表中。
- `/__calls` 显示凭证指纹和身份头，不含原文凭证。
- 用不同凭证并发调用时，各自的响应互不串扰。

**Verification:** 在 devbox 中执行 `node --test services/mock-mcp/test` 通过。

### U14. MCP 每用户凭证与部门工具授权

**Goal:** 员工在个人设置中配置自己的工具凭证（只写不回显，加密存储）；只有被部门授权的 MCP 服务的工具，才会出现在该部门的 agent 会话中；每次调用都注入调用者本人的凭证，并按当前授权复核。

**Requirements:** R11, R16, R6（实现 KTD10）

**Dependencies:** U5, U13

**Files:**
- `upstream/anything-llm/server/prisma/schema.prisma`
- `upstream/anything-llm/server/prisma/migrations/<timestamp>_mcp_credentials_and_workspace_tools/migration.sql`
- `upstream/anything-llm/server/models/userMcpCredential.js`
- `upstream/anything-llm/server/models/workspace.js`
- `upstream/anything-llm/server/utils/MCP/identity.js`
- `upstream/anything-llm/server/utils/MCP/index.js`
- `upstream/anything-llm/server/utils/MCP/hypervisor/index.js`
- `upstream/anything-llm/server/utils/agents/index.js`
- `upstream/anything-llm/server/utils/agents/ephemeral.js`
- `upstream/anything-llm/server/endpoints/mcpCredentials.js`
- `upstream/anything-llm/server/endpoints/mcpServers.js`
- `upstream/anything-llm/server/endpoints/workspaces.js`
- `upstream/anything-llm/server/index.js`
- `upstream/anything-llm/frontend/src/components/UserMenu/AccountModal/index.jsx`
- `upstream/anything-llm/frontend/src/models/mcpCredentials.js`
- `upstream/anything-llm/frontend/src/pages/WorkspaceSettings/AgentConfig/index.jsx`
- `upstream/anything-llm/frontend/src/locales/**/common.js`
- `upstream/anything-llm/server/__tests__/utils/MCP/credentials.test.js`
- `upstream/anything-llm/server/__tests__/models/userMcpCredential.test.js`
- `tests/e2e/60-mcp-credentials.test.mjs`

**Approach:**
- 凭证不通过任何接口返回，日志中做遮蔽。
- 只对 `per_user` 模式的服务、且只在身份 ALS 上下文内注入凭证头；缺少凭证时以 `credential_missing` 失败，不发出请求。
- 在工具挂载时按部门白名单过滤；每次调用时再按当前成员关系和白名单复核一遍，因为成员关系可能在会话中途发生变化。
- "缺少凭证"状态卡写明"需要先配置某服务的凭证"，并提供跳转到 AccountModal 对应分区的链接。
- AccountModal 的凭证分区只列出本部门已授权、且为 per_user 模式的服务。每行显示"已配置 / 未配置"，支持设置、替换和删除（删除前确认），保存失败时显示行内错误。本部门没有这类服务时，分区显示空状态说明。
- 管理员在工作区的 AgentConfig 页勾选允许的 MCP 服务，可选项来自 hypervisor 配置。

**Execution note:** 先写一条会失败的并发测试：让两个用户的调用经同一个共享客户端交错进行。

**Patterns to follow:** `server/utils/MCP/identity.js` 中的 `withMCPIdentity` 与 identityFetch、`server/__tests__/utils/MCP/identity.test.js` 的并发隔离用例、`server/utils/EncryptionManager`。

**Test scenarios:**
- 协议门禁：在 Web（websocket agent）和 `/v1`（CLI 发起 `@agent` 提问）两条路径上，上游真实的 agent provider 都能经 mock 模型触发 `ticket_lookup`，并拿到工具结果。
- Covers AE4。alice 和 bob 并发调用 `ticket_lookup`：mock MCP 的 `/__calls` 中，每次调用的凭证指纹都对应正确的调用者；各自的响应只含本人的工单。
- 缺少凭证时，工具调用以 `credential_missing` 失败，mock MCP 收不到任何请求。
- 部门未获授权时，agent 的工具列表中没有该工具；即使强行调用（例如通过工具开关），也会在 handler 中被拒绝。
- 会话中途成员关系被撤销，下一次调用被拒绝。
- 凭证接口：可以设置、替换、删除自己的凭证；读取时只返回"是否已配置"；无法访问他人的凭证；管理员只能看到各用户是否已配置。
- 配置和接口响应中，headers 与 env 的值都已遮蔽；日志中不含任何凭证。

**Verification:** jest 与 e2e 通过；`yarn translations:verify` 通过。

### U15. MCP 写操作确认、调用审计与工具界面

**Goal:** 非只读工具在 Web 中必须经用户确认，在 CLI 和 `/v1` 中被拒绝；每次工具调用都留下可查询的审计记录；界面展示工具调用的状态与错误、调用记录，以及凭证和授权配置。

**Requirements:** R12, R13（实现 KTD10、KTD14、KTD15）

**Dependencies:** U14

**Files:**
- `upstream/anything-llm/server/prisma/schema.prisma`
- `upstream/anything-llm/server/prisma/migrations/<timestamp>_tool_call_logs/migration.sql`
- `upstream/anything-llm/server/models/toolCallLog.js`
- `upstream/anything-llm/server/utils/MCP/index.js`
- `upstream/anything-llm/server/utils/agents/aibitat/plugins/websocket.js`
- `upstream/anything-llm/server/utils/agents/aibitat/plugins/http-socket.js`
- `upstream/anything-llm/server/endpoints/toolCallLogs.js`
- `upstream/anything-llm/server/endpoints/agentWebsocket.js`
- `upstream/anything-llm/server/index.js`
- `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/index.jsx`
- `upstream/anything-llm/frontend/src/components/UserMenu/index.jsx`
- `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/ToolApprovalRequest/index.jsx`
- `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/ToolCallStatus/index.jsx`
- `upstream/anything-llm/frontend/src/utils/chat/agent.js`
- `upstream/anything-llm/frontend/src/pages/ToolCallLogs/index.jsx`
- `upstream/anything-llm/frontend/src/main.jsx`
- `upstream/anything-llm/frontend/src/utils/paths.js`
- `upstream/anything-llm/frontend/src/components/SettingsSidebar/index.jsx`
- `upstream/anything-llm/frontend/src/locales/**/common.js`
- `upstream/anything-llm/server/__tests__/models/toolCallLog.test.js`
- `upstream/anything-llm/server/__tests__/utils/MCP/approvalAudit.test.js`
- `tests/e2e/61-mcp-approval-audit.test.mjs`

**Approach:**
- 参数脱敏：键名匹配 token、secret、password、authorization、key 等的值一律遮蔽，过长的值截断。
- 通道（web 或 api）由 handler 的类型判断。
- 确认超时单独记为"确认超时"，不与用户主动拒绝混在一起。
- 对非只读的 MCP 工具，确认卡不提供"始终允许"选项。
- 审计状态按 KTD10 的枚举落库；状态卡按该枚举展示，另有两个不落库的进行中状态"执行中""待确认"。`approval_required` 只出现在 api 通道，在调用记录页显示，不对应聊天状态卡（CLI 收到提示文本）。
- 确认卡展示服务名、工具名和脱敏后的参数；超时后卡片显示"确认已超时"，员工可以重新发起该请求。
- 调用记录页使用 PrivateRoute：员工从个人菜单进入，只能看到自己的记录；管理员从设置侧栏进入，可以按用户和状态筛选。
  - 列：时间、用户（员工视图不显示）、服务与工具、通道、状态、耗时；
  - 展开行显示脱敏后的参数和结果预览；
  - 按每页 50 条分页；
  - 页面覆盖加载中、空、错误三种状态。
- WebSocket 握手按 KTD15 校验 JWT：前端创建连接时经 `Sec-WebSocket-Protocol` 附带当前会话的 JWT。

**Patterns to follow:** 现有的 `ToolApprovalRequest`、`StatusResponse`、websocket 插件的 `requestToolApproval`、`server/models/eventLogs.js`，以及管理页面的路由与侧栏的角色过滤。

**Test scenarios:**
- Covers AE8。Web 中触发非只读工具时出现确认卡：确认后才执行，记录为 `succeeded` 且标记经过确认；拒绝后记为 `approval_rejected`，mock MCP 收不到任何调用。
- WebSocket 握手的 URL 中不含 JWT，服务端日志中也不出现该令牌。
- 经 `/v1` 或 CLI 触发非只读工具时，记为 `approval_required`，不产生任何副作用。
- 只读工具不弹出确认，成功后记录调用和耗时。
- mock 工具返回错误时，记为失败，界面显示错误卡。
- 调用记录接口：alice 只能看到自己的记录，管理员能看到全部，bob 读不到 alice 的记录。
- 脱敏：参数中类似 token 的键已遮蔽，结果预览已脱敏并截断。
- 用他人的 JWT 或不带 JWT 连接 invocation 的 WebSocket，连接被拒绝；用本人的 JWT 连接正常。
- 确认超时后，卡片显示"确认已超时"，审计记为确认超时；员工可以重新发起。
- 员工从个人菜单打开调用记录页，只看到自己的记录，页面上没有按用户筛选的控件。
- UI 运行验证：工具状态卡的各个状态、调用记录页的筛选。

**Verification:** jest、e2e 和 UI 证据都已具备。

### U16. 演示数据与端到端验收

**Goal:** 一条命令完成重置并播种完整的演示场景；完整的验收矩阵（AE1–AE8 加上附录 A 的权限回归矩阵）在 ckb 环境中全部通过；留存 UI 的运行证据。

**Requirements:** R3, R5, R14, R15（覆盖 AE1–AE8）

**Dependencies:** U5–U15

**Files:**
- `demo/seed.mjs`
- `demo/README.md`
- `tests/e2e/90-acceptance-matrix.test.mjs`
- `tests/e2e/README.md`
- `env/bin/e2e`
- `docs/validation/acceptance-report.md`
- `docs/validation/ui/`

**Approach:**
- 播种脚本补全完整的演示配置：模型白名单、MCP 配置、各用户的工具凭证、各用户的 API Key。
- 矩阵的每一行都对应一个具名测试；每次都在 `app-reset` 之后的全新环境上运行；报告中记录版本和镜像 digest。
- UI 演示路线：
  - 管理员导入文档、观察进度、重试失败任务；
  - alice 选择模型、提问、打开引用查看器、下载原件；
  - 工具调用、确认、查看调用记录；
  - bob 被拒绝的场景。

**Patterns to follow:** U3 建立的 e2e 客户端库和播种脚本。

**Test scenarios:**
- 附录 A 矩阵中的全部行。
- 可复现性：`app-reset` → 播种 → e2e，连续执行两次都通过（验证幂等）。

**Verification:** `acceptance-report.md` 逐项列出"AE → 对应测试 → 结果"，截图齐全。

### U17. 启动、演示、架构、测试口径与贡献记录文档

**Goal:** 评审能按文档从零启动并复现演示；能理解整体架构、权限强制点、一致性策略，以及工程测试与模型评测的区别；能看清哪些复用了上游、哪些是新增，以及上游补丁的边界。

**Requirements:** R14, R15, R1

**Dependencies:** U16

**Files:**
- `README.md`
- `docs/startup.md`
- `docs/demo.md`
- `docs/architecture/architecture.md`
- `docs/architecture/consistency-policy.md`
- `docs/architecture/threat-model.md`
- `docs/testing.md`
- `docs/contributions.md`
- `patches/`
- `CHANGELOG.md`

**Approach:**
- 架构文档：包含组件图和权限强制点表。
- 贡献记录：
  - 复用清单：AnythingLLM 已提供并原样使用的能力；
  - 每个单元的改动及涉及的文件；
  - 真实缺口 patch 的边界，以及上游 PR 说明的链接；
  - 行为变化；
  - 后续工作。
- 测试口径文档：
  - 工程测试证明了什么；
  - 模型效果评测本次没有执行，并给出方法建议：真实模型、黄金问答集、忠实度与引用精确率等指标。
- 启动说明：前置条件（Colima）、`env/bin/*` 各命令、常见问题排查。

**Test scenarios:**
- Test expectation: none -- 文档单元；在 U16 的运行中，按 `docs/startup.md` 在重置后的环境里执行一遍，并检查文档引用的路径都存在。

**Verification:**
- 文档中的命令都在 U16 中实际执行过。
- 文档引用的路径全部存在。

---

## Verification Contract

**Product Contract 确认：** inherited，出处为用户原始需求。Assumptions 一节为 unconfirmed，并且存在相关性局限：选型、规划、实现、评审都由同一个模型完成。

**最大的未证风险：** 上游能否在 Node 24、arm64、4.8 GiB 的 VM 中完成构建并运行。U1 和 U3 首先证明这一点；在它被证明之前，其他结论都不能宣称完成。

| 检查范围 | 命令（均在 ckb 环境内执行） | 期望证据 |
|---|---|---|
| 隔离 | `env/bin/verify-isolation` | 只发布了 `127.0.0.1:13001`；VM 只挂载本仓库 |
| 上游单测 | `env/bin/dx bash -lc 'cd upstream/anything-llm && yarn test'` | jest 汇总，与 U1 的基线对比没有回退 |
| 定向单测 | `env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest <各单元测试路径>'` | 本单元相关的测试全部通过 |
| Lint | `env/bin/dx bash -lc 'cd upstream/anything-llm && yarn lint:ci'` | 0 个错误 |
| i18n | `env/bin/dx bash -lc 'cd upstream/anything-llm && yarn translations:verify'` | 通过 |
| Swagger | `env/bin/dx bash -lc 'cd upstream/anything-llm/server && yarn swagger'`，然后对比 diff | `openapi.json` 与路由注释一致 |
| Mock 服务 | `env/bin/dx node --test services/mock-llm/test services/mock-mcp/test` | 通过 |
| 构建与起栈 | `env/bin/app-up` | 镜像构建成功，`/api/ping` 健康 |
| 端到端 | `env/bin/e2e`（依次执行 app-reset、播种、`node --test tests/e2e`） | AE1–AE8 与附录 A 全部通过 |
| 重启恢复 | `tests/e2e/restart-recovery.sh` | 任务在重启之后完成 |
| UI | 按 U16 的路线运行 agent-browser | 截图保存到 `docs/validation/ui/` |
| 上游补丁 | `scripts/export-patches.sh`，再把 patch 应用到纯净 SHA 上，运行 U4–U6 的 jest | 补丁可以独立应用，测试通过 |

**需要纳入回归的现有上游契约测试**（它们断言的正是本计划要修改的文件）：
- `server/__tests__/endpoints/api/mcpServers.test.js`
- `server/__tests__/utils/MCP/hypervisor.test.js`、`identity.test.js`、`index.test.js`
- `server/__tests__/utils/chats/apiChatHandler.test.js`、`openaiCompatible.test.js`、`agents.test.js`
- `server/__tests__/utils/helpers/chat/index.test.js`
- `server/__tests__/models/workspace.test.js`
- `server/__tests__/models/documentSyncQueue.test.js`
- `server/__tests__/jobs/sync-watched-documents*.test.js`
- `collector/__tests__/**`
- `frontend/src/locales/verifyTranslations.mjs`
- swagger 生成脚本

**证明意图：**

| 意图 | 状态 | 证明方式 |
|---|---|---|
| 上游在 ckb VM 中可构建、可运行 | required | U1 的基线记录与 U3 的复现记录 |
| `/v1` 没有遗漏的路由 | required | 路由清单测试与 e2e 矩阵 |
| 越权内容不进入模型上下文 | required | mock 模型的 prompt 记录断言（AE1） |
| Web 与 CLI 一致 | required | 官方 CLI 的 e2e（AE3） |
| 删除、更新一致性 | required | e2e（AE2）与 `fillSourceWindow` 单测 |
| 索引持久化与恢复 | required | 状态机单测与重启 e2e（AE6） |
| 工具凭证隔离 | required | 并发单测与 mock MCP 指纹的 e2e（AE4） |
| 写操作确认与调用审计 | required | e2e：脚本化的 websocket 客户端在 Web 路径上响应确认请求，同时覆盖 CLI 路径（AE8）；加 UI 运行验证 |
| 模型白名单 | required | 基于 mock 日志的 e2e（AE7） |
| UI 状态展示 | required | UI 运行截图。只对脚本覆盖到的流程成立，其余流程视为未验证 |
| 性能与规模 | not applicable | MVP 范围不涉及；不宣称任何性能结论 |
| 模型效果 | deferred | 不在本次范围内；由 `docs/testing.md` 说明方法（R15） |

**证据权威性：** `spec-work` 记录的命令输出属于 `transcribed`。验收报告中附带镜像 digest 和工作树状态（有提交时记 commit SHA，否则记 `git diff --stat` 的哈希）。只有 `required` 意图全部对应到实际结果、明确的不适用理由或带归属的延期项，才能宣称完成。

**各类命令的盲区：**
- jest：被 mock 的模型层证明不了真实 SQLite 上的查询和迁移行为，这部分由 e2e 补足。
- e2e：只覆盖脚本中列出的路由和流程，而且只在 arm64 的 Colima 上运行。
- UI 运行验证：只覆盖脚本化的流程，不做跨浏览器验证。
- mock 模型：只能证明模型收到了什么，证明不了回答质量。
- 重启测试：只在单节点上进行，不涉及多实例并发。

---

## Definition of Done

**全局：**
- U1–U17 全部完成；Verification Contract 中的命令都已执行并留存证据；AE1–AE8 和附录 A 全部通过。
- 主机上没有新增任何全局安装；`env/bin/verify-isolation` 通过。
- 真实缺口的 patch 已导出，并在纯净 SHA 上验证通过；文档齐全，其中的命令都实际执行过。
- 废弃的尝试性代码、临时文件和调试日志都已清除；延期事项全部登记在 Scope Boundaries 中。
- 未经用户授权，不做任何 commit、push 或上游提交。

| U-ID | 完成信号 |
|---|---|
| U1 | 上游已按固定 SHA 导入；Node 24 devbox 安装成功或已记录失败；jest 与 lint 基线已记录 |
| U2 | mock-llm 的测试通过，两个实例可配置 |
| U3 | 应用栈启动成功；冒烟通过；缺口红测已复现并记录在 `reproduction.md` |
| U4 | key 绑定用户与哈希存储的 jest 通过；迁移在数据库副本上成功 |
| U5 | 路由清单测试与 `/v1` e2e 通过；CLI 一致性通过；swagger 已重新生成 |
| U6 | 自助与管理界面可用；翻译校验通过；patch 可以独立应用 |
| U7 | 任务状态机的单测与索引 e2e 通过；重启恢复通过 |
| U8 | 替换与删除的 e2e 通过；墓碑化与回填过滤的单测通过；一致性策略文档完成 |
| U9 | 文档管理器的状态 UI 已有截图证据 |
| U10 | 页码、偏移与原件保留的单测通过 |
| U11 | 引用内容与原件接口的单测和 e2e 通过；UI 证据齐全 |
| U12 | 模型白名单的单测和 e2e 通过；UI 证据齐全 |
| U13 | mock-mcp 的测试通过 |
| U14 | 凭证隔离的并发单测与 e2e 通过 |
| U15 | 确认与审计的单测和 e2e 通过；UI 证据齐全 |
| U16 | 验收报告完整，全新环境下连续两次运行都通过 |
| U17 | 启动、演示、架构、测试口径与贡献记录文档全部完成并经过实际执行 |

---

## Appendix

### A. 权限回归矩阵

角色说明：alice 为研发部员工，bob 为财务部员工，ADM 为管理员。本表不使用 Actors 中的 A-ID，以免混淆。资源说明：docA 为研发部文档，docB 为财务部文档。

| 入口 | 主体 → 目标 | 期望 |
|---|---|---|
| Web stream-chat | alice → 财务部工作区 | 404，不含任何财务部 chunk |
| Web stream-chat | alice → 研发部工作区 | 200，sources 只含 docA |
| 检索前过滤 | alice 提出同时与 docA、docB 相关的问题 | 模型收到的 prompt 中没有 docB 的文本 |
| Web 文档内容与原件 | alice → docA / docB（直接猜 docId） | 200 / 404 |
| 未登录直接访问 | 匿名 → `/api/workspace/*`、内容与原件接口 | 401 或 404 |
| `/v1/auth` | alice 的 key | 200 |
| `/v1` chat 与 vector-search | alice 的 key → 财务部 | 404；访问研发部正常 |
| `/v1` workspaces | alice 的 key | 只返回研发部 |
| `/v1` 工作区写操作（新建、删除、更新设置、更新嵌入、置顶） | alice 的 key → 研发部 | 403 |
| `/v1` documents、admin、system、users、embed、MCP 写操作 | alice 的 key | 403 |
| `/v1` 管理类路由 | ADM 的 key | 200 |
| 未绑定的 key，或升级前的旧 key（未经管理员确认） | 除公开豁免 `env-dump` 外的任意 `/v1` 路由 | 401 |
| key 生命周期 | alice 被停用 / 被移出工作区 / key 被吊销 | 401 / 404 / 403，都立即生效 |
| 官方 CLI | alice 的 key，`-w` 研发部 / 财务部 | 与 Web 的结果相同 |
| 聊天历史与 thread | bob → alice 的历史 | 404；Web 与 `/v1` 结果一致 |
| 删除后的历史引用 | alice → 已删除的 docA | 显示墓碑、没有文本、下载返回 404 |
| 删除或更新后检索 | alice | 不再命中旧 chunk；更新后命中新内容 |
| 部门调整 | alice 从研发部调到财务部 | 原研发部的文档和 thread 全部返回 404 |
| 索引状态 | alice / ADM | alice 只能看到本工作区，且看不到错误详情；只有 ADM 能重试 |
| Agent WebSocket | 用 bob 的 JWT 或不带 JWT 连接 alice 的 invocation | 连接被拒绝 |
| MCP 凭证 | alice、bob 并发调用 | 各自只收到本人的数据，凭证指纹一一对应 |
| MCP 写工具 | alice 经 Web / 经 CLI | 需要确认 / 被拒绝，且不产生副作用 |
| MCP 调用记录 | alice / bob / ADM | 本人 / 本人 / 全部 |
| MCP 管理与配置 | alice、alice 的 key | 403；ADM 读取配置时凭证已遮蔽 |
| 记忆 | alice | `memory_enabled` 为 false |
| 原件下载响应头 | alice 下载一份含 HTML 的 TXT | 带 attachment 与 nosniff，浏览器不渲染 |
| 路径穿越 | 文档名含 `../` | 被拒绝 |
