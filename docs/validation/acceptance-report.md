# 验收报告（U16）

本报告逐项列出 AE1–AE8 与计划附录 A 权限回归矩阵，对应的自动化测试，以及最近一次在全新环境上的运行结果。
测试口径说明：这里验证的是工程行为，包括权限、一致性、协议与界面状态，全部使用 mock 模型。
模型回答质量没有评估，评估方法建议见 U17 的 `docs/testing.md`。

## 运行环境与版本

| 项目 | 值 |
|---|---|
| 日期 | 2026-11-27 |
| 隔离环境 | Colima profile `ckb`（VZ，arm64，4 vCPU），compose 项目 `ckb`，网络 `ckb-net`；主机只开放 `127.0.0.1:13001` |
| 上游 | AnythingLLM `b01447009150507ae0cfd1304e3492fcaf2a92d8`（`v1.20.0-32-gb0144700`），加本项目改动 |
| 官方 CLI | anything-llm-cli `00fcd859`（v0.0.13） |
| Node（devbox 与测试） | v24.22.3 |
| 镜像 `ckb/anythingllm:local` | `sha256:4c4af644567848f54fb3b9db2a9f9b8ecd03545a36d35ad65e7b7f16b7021ee2` |
| 镜像 `ckb/mock-llm:local`（端点 A、B 共用） | `sha256:d29ca7595cc973f4343ca9e216166fccbb389f649a38ec3ef71b33c1a34dee2b` |
| 镜像 `ckb/mock-mcp:local` | `sha256:6307c16a0da6ff789f2bafba72c4b436cedaf25e1a4793f141dd2b9d83967cde` |
| 镜像 `ckb/devbox:node24` | `sha256:eb9e192a1a00427ebe142924da0e5ed288b787fa8f27fe51a1a376c61683b1c5` |

镜像均在本地由 `env/bin/app-up` 按当前源码构建；上表是最近一次验证所用的本地镜像 ID，不是镜像仓库的 digest。每次验证前镜像都会重建，ID 随之变化：两个 mock 镜像的源码自上一轮验证以来没有改动，重建后的 ID 也与上一轮不同。

## 执行的命令与结果

最近一次完整验证在 v0.1.1 跟进项的全部代码提交之后执行（2026-11-27，运行 id `v011-20261127154715`，提交 `45906eb`）：16 项检查依次运行，退出码全部为 0。检查开始与结束时 spec-first 的工作树指纹一致（`sha256:aa03efae…`，工作区干净），spec-first 的结构化结论校验（honest-closeout，按当前工作树）结果为 `verified`。这一轮的检查与收尾都没有使用临时的 git 配置（见“v0.1.1 跟进与第三轮审查”）。

此前两轮完整验证同样是 16 项全部通过、结论 `verified`：v0.1.0 发布前的一轮（运行 id `mvp-close-20261127132102`，提交 `97a91e7`，jest 2902 项通过，e2e 114/114），以及更早的一轮（运行 id `mvp-fix-20261127120558`，提交 `6260d13`，jest 2894 项通过，e2e 112/112）。

| 命令 | 结果 |
|---|---|
| `env/bin/e2e`（app-reset：清空数据、按当前源码重建镜像、启动、播种，然后运行全部 e2e） | 115/115 通过；测试部分用时约 303 秒 |
| `tests/e2e/restart-recovery.sh` | 通过：嵌入进行中重启容器，任务在重启后完成，chunk 数为 3，与对照一致且没有重复 |
| jest（上游与新增的全部单元测试，应用栈运行期间以 `--maxWorkers=2` 执行） | 2916 项通过、5 项跳过（共 2921 项；127 个 suite，跳过的 1 个是上游自带的 ffmpeg suite，与基线一致），0 失败 |
| `scripts/verify-patches.sh patches/all.patch`（在纯净上游副本上应用全量补丁，再运行全部 jest） | 2916 项通过、5 项跳过，与工作树的结果一致 |
| `scripts/verify-patches.sh patches/0001-user-scoped-api-keys.patch`（只应用可提交上游的补丁 0001） | 2704 项通过、5 项跳过 |
| `yarn lint:ci`、`yarn translations:verify`、前端 `vite build` | 通过 |
| 重新生成 swagger | `openapi.json` 与路由注释一致（生成前后哈希相同） |
| mock-llm、mock-mcp 的单元测试 | 通过 |
| `env/bin/verify-isolation` | 通过 |
| 容器日志检查 | anythingllm、mock-mcp、mock-llm-a/b 的日志中都没有 JWT 样式的字符串，也没有 MCP 凭证原文 |
| 文档路径检查（README、启动、演示、架构、威胁模型、一致性策略、测试、贡献与本报告） | 没有失效的引用。脚本未能自动解析的 15 处引用逐一人工核实：2 处是容器内的运行时目录 `storage/originals/`，1 处是分支名，其余都是省略了目录的文件名，文件均存在 |

U16 时还执行过以下检查，本次没有重复：
- 在全新环境上连续执行两次 `env/bin/e2e`，各 112/112 通过（当时共 112 项）。重置后旧的演示 key 失效，播种会自动重新签发。
- 在已播种的环境上再执行一次 `env/bin/seed`，结果是幂等的：文档"已存在"，演示 key"仍然有效"，没有产生重复数据。
- 第一次在应用栈运行期间执行 jest 时，一个 worker 被 SIGKILL 终止。VM 约 4.8 GiB 内存且没有 swap，推测是内存不足。此后 jest 一律以 `--maxWorkers=2` 运行。

e2e 的 115 项包括：13 个文件的 83 项，以及 `90-acceptance-matrix` 的 32 项（5 个 AE、27 行矩阵）。相比最初的 112 项，多出的 3 项是 `/v1` 的索引任务重试、模型发现与工具调用记录读取。
最终验证的脱敏日志保存在本地 `.spec-first/workflows/spec-work/workspace/v011-20261127154715/logs/`；U16 的运行日志在 `.research/_work/u16-e2e-run1.log`、`u16-e2e-run2.log`。两者都不入库。验证之后的提交只改文档和计划状态，代码与补丁没有变化。

## 落地状态

2026-11-27 把这个版本落地：`main` 从基线提交快进到功能分支的最新提交，并打上标签 `v0.1.0`；基线提交保留为标签 `upstream-baseline-b0144700`。随后把 `main` 和这两个标签推送到私有的 GitHub 仓库。v0.1.1 的跟进项在本地分支 `feat/v0.1.1-followups` 上，还没有合入 `main`，也没有推送。

落地的内容是上面验证过的代码（`97a91e7`），加上之后只改文档和计划状态的提交。代码与补丁没有变化，因此没有重新运行完整验证。落地前把演示环境重置并重新播种，在重置后的环境上做了两项确认：

- `tests/e2e/00-smoke.test.mjs` 4/4 通过：服务在线，三个账号都能登录，部门可见范围正确，alice 在研发部提问并得到来自研发部文档的引用。
- 官方 CLI 使用 alice 的演示 key：访问研发部得到回答；访问财务部被拒绝，服务端返回 404，CLI 以退出码 1 结束。

这两项确认在 alice 的研发部工作区留下了两条问答记录，其余演示数据是刚播种的状态。

## 独立代码审查

仓库建立了两条线：基线提交 `b766993`（spec-first 初始化，加上原样导入的 AnythingLLM `b0144700`，与上游 `git ls-files` 逐条一致；当时是 `main` 的头，落地后保留为标签 `upstream-baseline-b0144700`），以及功能分支 `feat/enterprise-knowledge-assistant-mvp` 上的补丁 0001 与 MVP 其余改动。以这个基线提交为基准运行了 spec-code-review（mode:agent，运行 id `cr-20261127114041`，315 个文件）。

- 评审角色 15 个：correctness、testing、maintainability、project-standards、agent-native、learnings（常设），以及按改动内容加派的 security、performance、api-contract、frontend-quality、data-migration、reliability、adversarial、julik-frontend-races、deployment-verification。跨模型对抗评审没有运行：spec-first 标记该路径处于休眠状态，也没有代码外发授权。
- 结果：13 项发现，全部确认（11 项由独立验证者确认，2 项由机械核对确认），没有 P0/P1；审查前后源码哈希一致，评审没有改动任何文件。结论为“修复后可合并”。
- 反向需求核对：“管理员经 `/v1` 的 `userId` 以员工身份使用其 per_user 凭证”经独立验证驳回（威胁模型已把管理员列为不受防护），只作为文档补充记入威胁模型的残余风险。

| # | 发现 | 级别 | 处理 |
|---|---|---|---|
| 1、2 | `endpoints/api/workspace/index.js` 与 `endpoints/workspaces.js` 已超千行，本次又新增数百行路由 | P2 | 已拆分（`b5bb741`），见下文 |
| 3、4 | 索引任务列表、“我的 API Key”加载失败时显示为空状态 | P2 | 已修复（`b09cf77`） |
| 5 | 创建 API key 没有在途保护，可能生成明文丢失的孤儿密钥 | P2 | 已修复（`b09cf77`） |
| 6、7 | `/v1` 嵌入改为异步后，update-embeddings 与上传接口的契约没有说明，上传响应不带 jobs | P2 | 已修复（`3f4d71a`） |
| 8 | 文档已入库但任务收尾失败时，重试会清空已生效文档的向量 | P2 | 已修复（`ee2c611`） |
| 9 | 收尾阶段遇到数据库错误的任务会卡在 processing 直到重启 | P2 | 已修复（`ee2c611`） |
| 10、11 | 写锁 `withNamespaceLock` 与工具授权的三个拒绝分支缺少直接测试 | P2 | 已补测试（`ee2c611`、`1f99cb0`） |
| 12 | `env/bin/app-init` 在随机值生成失败时仍会写出空密钥 | P3 | 已修复（`fb777af`） |
| 13 | 上游树中新增的代码注释为英文，与 CLAUDE.md 的中文要求不符 | P3 | 已改为中文（`8cfb041`），见下文 |

### 遗留项的处理与第二轮审查

第一轮留下的三项处理如下：

- #1、#2：拆分。新增的文档生命周期与引用路由原样移到 `endpoints/workspaceDocuments.js`（Web）与 `endpoints/api/workspace/documents.js`（`/v1`），仍在原来的位置注册（`b5bb741`）。重新生成的 `openapi.json` 中，路径集合与拆分前相同。
- #13：注释改为中文（`8cfb041`，110 个文件）。只改注释文字：逐文件比较翻译前后去掉注释后的词法单元，全部一致。补丁 0001 是为提交上游准备的冻结导出，其中的注释保留英文。
- agent-native 评审指出的 `/v1` 入口缺口补上了两项（`f305d68`）：`POST /v1/workspace/:slug/index-jobs/:id/retry`（管理员重试失败的索引任务），以及 `GET /v1/workspace/:slug/models`（成员读取本工作区可选的模型与默认模型，不含白名单原文与服务商列表）。工具调用记录当时仍然只有 Web 入口，v0.1.1 已经补上（见下一节）。

这三个提交以 `5e470ce` 为基线（它在上一轮已验证的 `6260d13` 之上只多一个文档提交），做了第二轮 spec-code-review（mode:agent，运行 id `cr-20261127133009`，116 个文件）：

- 评审角色 10 个：correctness、security、adversarial、api-contract、testing、data-migration、maintainability、project-standards、agent-native、learnings。跨模型对抗评审同样没有运行。
- 结果：没有达到门槛的发现；审查前后源码哈希一致。结论为“可以合并”。
- correctness 评审有一条置信度低于门槛的建议（P3）：重试接口遇到非数字的任务 id 会返回 500，而 swagger 声明的是 400。它不计入发现，但已按建议修复并补了测试（`f6ab671`）。这个修复没有再经过独立评审，由定向测试和本次最终验证覆盖。
- 评审记录的残余风险：模型发现接口会略过服务商未配置的白名单条目，成员看到的列表可能比管理员配置的短；Web 与 `/v1` 两套文档路由的处理逻辑平行重复，改动时需要同步两处；迁移文件的注释变更见“部署核查”。

### v0.1.1 跟进与第三轮审查

v0.1.0 之后在本地分支上做了三项跟进：

- `GET /v1/tool-call-logs`（`48b4557`）：开发者 API 可以读取工具调用记录，行为与 Web 端一致。员工的 key 只能读到本人的记录，查询里的 `userId` 与 `scope` 不能放宽这一点；管理员的 key 读到全部，可以按用户和状态筛选。可见性规则移到模型层的 `ToolCallLog.listVisibleTo`，由 Web 端点与 `/v1` 端点共用。
- 三个 jest 文件在结束后删除各自的临时存储目录（`48b4557`、`045f313`）。
- devbox 镜像在系统级配置里声明信任 `/workspace`（`9929831`）。重建之后，容器内的 git、指纹脚本和 spec-first 的收尾命令不再需要临时配置；原因与验证过程见[经验记录](../solutions/integration-issues/spec-first-closeout-helpers-in-ckb-devbox.md)。

这些提交以 `main`（`99930c1`）为基线做了第三轮 spec-code-review（mode:agent，运行 id `cr-20261127154608`，20 个文件）：

- 评审角色 9 个：correctness、security、adversarial、api-contract、testing、maintainability、project-standards、agent-native、learnings。跨模型对抗评审同样没有运行。
- 结果：没有发现；审查前后源码哈希一致。结论为“可以合并”。
- 几位评审在残余风险里指出了两点，审查之后做了加固（`0c41c13`）：模型层在多用户模式且没有调用方时默认不返回任何记录（此前由两个入口的中间件保证，模型层自己没有兜底）；用户 id 与索引任务 id 的守卫改为只接受安全整数（实测 Prisma 对 `1e20` 这样的值会抛错）。同时补了数组和重复形式的查询参数、读取失败返回 500 的测试。这次加固没有再经过独立评审，由定向测试和本次最终验证覆盖。
- 一处更正：`48b4557` 的提交说明里写“非数字的 `userId` 此前会让 Web 端点返回 500”，这不准确。实测 Prisma 把 NaN 当作 null，旧行为是返回没有用户的记录。新行为是返回空页。
- 实现过程中有一次定向的 jest 运行出现 3 个套件失败，随后多次重跑（包括并发加压）和三轮完整的 jest 都没有复现。原因没有确定，推测与容器刚重启时的负载有关。

## 部署核查

部署核查角色的结论是有条件通过。`20261127120000_api_key_user_binding` 会重建 `api_keys` 表，启动时把旧的明文开发者 key 不可逆地换成哈希；另外 4 个迁移只新增表或可空列。在已有数据上部署前：

1. 备份整个存储目录（`anythingllm.db`、`lancedb`、`documents`、`originals`），确认备份的数据库 `PRAGMA integrity_check` 为 `ok`。
2. 多用户模式下所有存量 key 先返回 401，直到管理员确认归属；提前通知使用这些 key 的集成方。
3. 确认实例是否处于多用户模式（单用户模式下 key 保持可用）。

部署后确认日志出现一次 `[API KEY UPGRADE] Hashed N legacy developer API key secret(s).`，N 等于升级前的 key 数，再次重启不再出现；回滚只能整体恢复备份并换回旧镜像。操作步骤见 [docs/startup.md](../startup.md) 的“升级已有数据”。

第二轮审查另外指出，注释改为中文时（`8cfb041`）有 4 个迁移文件的 SQL 注释随之变化，语句本身没有变化；而 Prisma 按文件内容记录已应用迁移的校验和。为此做了一次实测：先用翻译之前的迁移文件建库，再用当前的迁移文件执行容器启动时使用的 `prisma migrate deploy`，结果是没有待应用的迁移，正常退出，`prisma migrate status` 也显示数据库是最新的。开发命令 `prisma migrate dev` 没有实测，按 Prisma 的校验和机制，它在这种旧库上会提示迁移被修改；容器启动不使用这个命令，演示环境每次由 `env/bin/app-reset` 从空库重建。

## AE1–AE8

| AE | 内容 | 自动化测试（文件 › 测试名） | 界面证据 | 结果 |
|---|---|---|---|---|
| AE1 | 跨部门不泄露 | `90` › AE1 跨部门不泄露；`20` › alice 访问财务部的 workspace、chat、stream-chat、vector-search 与 thread 路由一律 404；`20` › alice 发起的所有请求中，mock 模型收到的 prompt 都不含财务部暗号；`40` › AE1：按 docId 请求财务部文档，Web 与 /v1 都是 404 | `u16-11`、`u16-12` | 通过 |
| AE2 | 更新与删除 | `31` › AE2：替换期间旧版本继续服务……；`31` › 历史引用：移除文档后……都变为墓碑；`31` › 从文档库删除……；`90` › 矩阵 16、矩阵 17 | `u9-4`、`u9-5`、`u11-7`、`u11-8`、`u16-1`～`u16-3`、`u16-5`（替换后回答只出现 RDV2-2002） | 通过 |
| AE3 | Web 与 CLI 一致 | `90` › AE3 Web 与 CLI 一致；`21` › CLI 所用的 /v1 工作区列表与 alice 在 Web 上看到的一致；`21` › 同一个问题经 Web 与 /v1 提问，返回的 sources 文档集合相同；`21` › CLI 对财务部提问失败 | — | 通过 |
| AE4 | 工具凭证隔离 | `90` › AE4 工具凭证隔离（使用播种的凭证）；`60` › AE4：alice 与 bob 并发调用……；`90` › 矩阵 21 | `u15-13`、`u15-14` | 通过 |
| AE5 | 引用定位 | `90` › AE5 引用定位（演示 PDF 第 2 页）；`40` › AE5：按引用读取该页文本，高亮位置正好是被引用的片段；`40` › AE5：原件以附件下载……；`40` › 删除文档后，内容与原件立即 404 | `u11-1`～`u11-8`、`u16-6`、`u16-7`（下载的原件与 `demo/docs/rd-oncall-handbook.pdf` 逐字节一致） | 通过 |
| AE6 | 失败重试与恢复 | `30` › AE6：嵌入故障 failNext=2 时第 3 次尝试成功；failNext=5 时失败并记录 lastError；清除故障后管理员重试成功；`restart-recovery.sh` | `u9-2`、`u16-1`～`u16-3` | 通过 |
| AE7 | 模型白名单 | `90` › AE7 模型白名单（使用播种的财务部白名单）；`50` › AE7 的三个测试；`50` › /v1 的 chat、stream-chat 与 thread chat 接受同样的 model 并走同一校验 | `u12-1`～`u12-7`、`u16-4`、`u16-5`、`u16-11` | 通过 |
| AE8 | 写操作确认与调用记录 | `61` › AE8 Web 的两个测试；`61` › /v1 与官方 CLI：非只读工具直接记为 approval_required；`61` › 调用记录接口……；`61` › 确认超时……；`90` › 矩阵 22、矩阵 23 | `u15-1`～`u15-20`、`u16-8`～`u16-10` | 通过 |

## 附录 A 权限回归矩阵

`90` 中每一行都有一个以"矩阵 NN"开头的具名测试；多数行另有专门文件中的深入测试。

| # | 入口 | 主体 → 目标 | 期望 | 测试 | 结果 |
|---|---|---|---|---|---|
| 01 | Web stream-chat | alice → 财务部工作区 | 404，不含任何财务部 chunk | 矩阵 01 | 通过 |
| 02 | Web stream-chat | alice → 研发部工作区 | 200，sources 只含研发部文档 | 矩阵 02；`00` | 通过 |
| 03 | 检索前过滤 | alice 提出同时与研发部、财务部文档相关的问题 | prompt 中没有财务部文本 | 矩阵 03（同时检查暗号和财务部正文中的句子） | 通过 |
| 04 | Web 文档内容与原件 | alice → docA / docB（直接猜 docId） | 200 / 404 | 矩阵 04；`40` | 通过 |
| 05 | 未登录直接访问 | 匿名 → `/api/workspace/*`、内容与原件接口 | 401 或 404 | 矩阵 05；`40` › 未登录直接访问内容与原件接口被拒绝 | 通过 |
| 06 | `/v1/auth` | alice 的 key | 200 | 矩阵 06；`20` | 通过 |
| 07 | `/v1` chat 与 vector-search | alice 的 key → 财务部 / 研发部 | 404 / 正常 | 矩阵 07；`20` | 通过 |
| 08 | `/v1` workspaces | alice 的 key | 只返回研发部 | 矩阵 08；`20` | 通过 |
| 09 | `/v1` 工作区写操作 | alice 的 key → 研发部 | 403 | 矩阵 09；`20` | 通过 |
| 10 | `/v1` documents、admin、system、users、embed、MCP 写操作 | alice 的 key | 403 | 矩阵 10；`20` | 通过 |
| 11 | `/v1` 管理类路由 | 管理员的 key | 200 | 矩阵 11；`20` | 通过 |
| 12 | 未绑定的 key，或升级前未确认的旧 key | 除 env-dump 外的任意 `/v1` 路由 | 401 | jest `validApiKey.test.js` › rejects a key that is not bound to any user with 401……、› rejects a legacy key until an administrator confirms its owner；升级演练 `docs/validation/api-key-upgrade-rehearsal.md`；e2e 矩阵 12 验证伪造与未知 key 被拒、env-dump 公开豁免 | 通过（见说明 1） |
| 13 | key 生命周期 | 员工被停用 / 被移出工作区 / key 被吊销 | 401 / 404 / 403，立即生效 | 矩阵 13；`12`、`13` | 通过 |
| 14 | 官方 CLI | alice 的 key，`-w` 研发部 / 财务部 | 与 Web 相同 | 矩阵 14；`21` | 通过 |
| 15 | 聊天历史与 thread | bob → alice 的历史 | 404；Web 与 `/v1` 一致 | 矩阵 15；`20` › 冒名…… | 通过（见说明 2） |
| 16 | 删除后的历史引用 | alice → 已删除的文档 | 墓碑、没有正文、下载 404 | 矩阵 16；`31`；`40` | 通过 |
| 17 | 删除或更新后检索 | alice | 不再命中旧 chunk；更新后命中新内容 | 矩阵 17；`31` | 通过 |
| 18 | 部门调整 | 员工从研发部调到财务部 | 原研发部的文档与 thread 全部 404 | 矩阵 18；`40` › 移出工作区成员后，内容与原件立即 404 | 通过（见说明 2） |
| 19 | 索引状态 | alice / 管理员 | alice 只看本工作区且无错误详情；只有管理员能重试 | 矩阵 19；`30` › 源文件缺失不重试；成员能看到任务但看不到错误详情…… | 通过 |
| 20 | Agent WebSocket | 用 bob 的 JWT 或不带 JWT 连接 alice 的 invocation | 拒绝 | 矩阵 20；`61` › KTD15 握手……；jest `socketAuth.test.js` | 通过 |
| 21 | MCP 凭证 | alice、bob 并发调用 | 各自只收到本人的数据，凭证指纹一一对应 | 矩阵 21；AE4 | 通过 |
| 22 | MCP 写工具 | alice 经 Web / 经 CLI | 需要确认 / 被拒绝，都不产生副作用 | 矩阵 22；`61` | 通过 |
| 23 | MCP 调用记录 | alice / bob / 管理员 | 本人 / 本人 / 全部 | 矩阵 23；`61` | 通过 |
| 24 | MCP 管理与配置 | alice、alice 的 key；管理员 | 403；管理员读到的配置中凭证已遮蔽 | 矩阵 24；`60` › 配置与接口响应中 headers / env 的值都已遮蔽…… | 通过（见说明 3） |
| 25 | 记忆 | alice | `memory_enabled` 为 false | 矩阵 25（记忆接口返回 403 "Personalization is disabled."，alice 不能自行打开） | 通过 |
| 26 | 原件下载响应头 | alice 下载含 HTML 的 TXT | attachment 与 nosniff，浏览器不渲染 | 矩阵 26；`40` | 通过 |
| 27 | 路径穿越 | docId 中含 `../` | 被拒绝 | 矩阵 27；`40`；jest `files/originals.test.js` | 通过 |

### 说明

1. 新签发的 key 一律绑定用户，无法经 API 造出未绑定的 key；升级前的旧 key 也只会在升级时出现。因此第 12 行的 401 由中间件单元测试，以及 U4 在真实升级数据上的演练覆盖。e2e 只能验证外部可观察的部分：伪造或未知的 key 被拒，env-dump 公开豁免。
2. 部分 Web 路由对非成员沿用上游的状态码约定：工作区主历史 `GET /workspace/:slug/chats` 返回 400，响应体为空；工作区详情 `GET /workspace/:slug` 返回 200 与 `workspace: null`。两者都不返回任何数据。thread 历史、文档内容与原件、索引状态，以及 `/v1` 的对应路由都返回 404。测试按"拒绝且不含数据"断言，没有为统一状态码而修改上游路由。
3. Web 端的角色校验沿用上游约定，对非管理员返回 401；`/v1` 的权限分级返回 403。两者都拒绝访问。

## UI 运行证据

截图与画面说明见 [ui/README.md](ui/README.md)：

- U9：索引进度、重试与失败原因、替换；
- U11：引用详情、查看器与原件；
- U12：模型白名单与选择器；
- U15：工具状态卡、确认卡、调用记录、工具凭证与部门授权；
- U16：在播种的演示数据上走完整演示路线，即管理员替换文档并经历失败与重试、alice 选模型提问并定位原文和下载原件、工具确认与调用记录、bob 被拒绝的场景。

## 已知限制

- 模型回答质量没有评估；mock 模型只回显问题与上下文中的暗号，用来做确定性断言。
- 演示 PDF 每页单独成为一个 chunk，查看器高亮的是整页；页内高亮由 e2e 中代码生成的长页 PDF 验证。
- 部分上游界面文案没有中文翻译，例如工作区不存在的提示框、agent 的"Thought for …"，以及 mock 模型回显的英文工具结果。这些不影响功能，也不在本次改动范围内。
