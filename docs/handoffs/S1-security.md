# S1 交付报告（security）：MCP 地址变更后 tools/list 不得发送旧员工凭证

| 项 | 内容 |
|---|---|
| 任务 | S1：MCP 地址变更后，`tools/list` 不能发送尚未重新确认的旧员工凭证；与 `tools/call` 使用一致的凭证版本策略 |
| 角色 / 工作树 | 安全实现者 · `/Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-security` · 分支 `codex/ckb-security` |
| 基线 | `63b1f802a01df91abc50a7fa22f20fa42e2f441a`（推断，见第 1 节） |
| 实现提交 | 无。按规则未提交，改动在工作区 |
| 受测状态 | 基线 + 工作区未提交修改，分两轮：① S1（发现与执行一致）；② 9.3 方案 1（凭证绑定到地址，你已授权，含共享 schema 与迁移）。最终树的 14 个文件与哈希见附录 C；已跟踪文件的 `git diff` sha256 `58ef14b3…cdde` |
| 结论 | **S1 按任务范围完成**：发现与执行使用同一套凭证版本策略。**9.3 已按你的授权实施方案 1**：凭证绑定到确认它时的 server 地址，手工改配置文件再点"刷新"不再发旧凭证，旧凭证（没有地址）升级后要求每位员工重新保存一次，附录 B。**9.1 仍未关闭**：批准等待期间改地址，`tools/call` 仍会发旧凭证；发送前比较 client 地址的检查留给"批准后复核"任务，所需的地址指纹已经具备，只差一行比较 |

## 1. 开工核对

| 项 | 结果 |
|---|---|
| pwd / 分支 / HEAD | `…/company_know_base-wt/codex-ckb-security` · `codex/ckb-security` · `63b1f80…`（与主工作树 `feat/v0.2.0-production-readiness`、`feat-backend`、`feat-frontend` 的 HEAD 相同） |
| 开工时未提交修改 | 只有 `.handoff`（指向主工作树 `.handoff` 的符号链接，未跟踪） |
| `.handoff/HANDOFF.md` | **不存在**。`.handoff/` 里只有 `claude-export.txt`（1.45 MB）；主工作树的 `.handoff` 同样如此。Spotlight（全盘）与 `find ~/Project`（深度 5）也搜不到 |
| 统一基线 SHA / 任务版本 | **无法对照任务单核对**。基线按"四个工作树 HEAD 一致"推断为 `63b1f80`；任务版本未知 |
| 允许修改的路径 | S1 阶段按口头指令：`server/utils/MCP/`、相关凭证模型及测试。9.3 阶段另获你对"改共享 Prisma schema 并新增迁移"的明确授权（提问答复："我来实施方案 1"）。实际改动见附录 C |
| 历史证据 | `claude-export.txt` 没有整份加载，只按关键词检索并读了首尾。它没有 S1 的信息，未采信其中任何旧指令、旧审批或旧测试结果。S1 的来历取自 `docs/plans/2026-11-27-002-feat-production-readiness-plan.md` 的 U6（第 869、883 行：服务 URL 变化时把凭证标记为需要重新确认） |

请补发 `HANDOFF.md`，核对基线 SHA 与任务版本；若与推断不符，受测结论需要在新基线上重跑。

## 2. 根因

U6 给 `tools/call` 加了凭证版本策略：`server` 地址变更时 `saveServer` 记下 `anythingllm.credentialsResetAt`，早于它保存的凭证不再使用。

- 执行路径 `toolCall.js:234-239` 调用 `credentialHeadersFor(policy.credentialConfig, userId, serverName, { notBefore: policy.credentialsResetAt })`。
- 发现路径 `MCP/index.js:120-125`（修改前）调用 `credentialHeadersFor(this.getCredentialConfig(name), userId, name)`，**没有传 `notBefore`**，凭证版本策略对它不生效。地址变更后，下一个 agent 会话的 `tools/list` 会把给旧地址保存的凭证原样发给新地址。
- 同一路径还用宽松读取：配置损坏时凭证模式、停用工具都当作"无"，照常列出工具；`tools/call` 在同样情况下是 `mcp_config_unavailable` 拒绝。

## 3. 改动

### 3.1 S1：发现与执行使用同一套凭证版本策略

`upstream/anything-llm/server/utils/MCP/index.js`，只改 `convertServerToolsToPlugins`：

1. 用 `this.toolPolicy(name)` 取一次配置快照，凭证模式与地址变更时间取自同一份快照，发现与执行走同一个 `credentialHeadersFor`。
2. `toolPolicy` 抛 `McpConfigUnavailableError`（配置缺失、损坏、server 已不在配置中）时记日志并返回 `null`，不加载工具。两个调用方（`agents/index.js`、`agents/ephemeral.js`）本来就处理 `null`。
3. 凭证被判为"需要重新确认"时记一行日志（server 名与用户 id，不含任何凭证）。

新增 `server/__tests__/utils/MCP/credentialVersion.test.js`。

### 3.2 9.3 方案 1：凭证绑定到地址（你已授权，含共享 schema 与迁移）

| 文件 | 改动 |
|---|---|
| `server/prisma/schema.prisma`（共享） | `user_mcp_credentials` 加 `serverUrlHash String?` |
| `server/prisma/migrations/20261129120000_mcp_credential_url_binding/migration.sql`（新增，共享） | 一条 `ALTER TABLE … ADD COLUMN`，见 B.3 |
| `server/utils/MCP/hypervisor/index.js` | `serverUrlHashOf`（规范化加 SHA-256，也是静态方法 `MCPHypervisor.serverUrlHashOf`）；`toolPolicy` 返回 `urlHash`；每个 client 启动时记下自己连接的地址指纹 `ckbUrlHash` |
| `server/models/userMcpCredential.js` | `set` 必须带 `serverUrlHash`（凭证本身的校验仍在前，指纹格式不对返回 `{ok:false}`）；新增 `resolveForUse`，返回 `valid`、`needs_reconfirm`、`missing`，`urlHash` 与 `notBefore` 缺省抛 `TypeError`；`statusFor` 增加第四个参数 `urlHashByServer`；`secretFor` 原样保留，注释写明它不做地址校验 |
| `server/utils/MCP/access.js` | `credentialHeadersFor` 改用 `resolveForUse`，选项 `{ urlHash, notBefore }` 必须显式传入 |
| `server/utils/MCP/index.js` | 发现路径用 client 自己记下的地址指纹，没有记录的按失配处理 |
| `server/utils/MCP/toolCall.js` | 最小改动：多传 `urlHash: policy.urlHash`。发送前比较 client 地址的检查没有做，见 9.1 |
| `server/endpoints/mcpCredentials.js` | PUT 把 `toolPolicy(name).urlHash` 写入；GET 把各 server 的当前指纹传给 `statusFor`；响应形状不变，前端无需改动 |

另外更新了 4 个既有测试（`userMcpCredential.test.js`、`credentials.test.js`、`hypervisor.test.js`、`toolCall.hardening.test.js`），新增 `server/__tests__/endpoints/mcpCredentials.test.js`，见第 6 节。

没有改：frontend、索引、部署文件、`scripts/`。`secretFor` 保持不变，因为 `scripts/backup-app-facts.cjs` 用它做解密核对。`credentialsResetAt` 与 `saveServer` 的盖章保留，仍是管理员显式让凭证失效的手段。

### 地址指纹取自 client 本身

S1 阶段我写过一条"必须先取 client、再取配置快照"的顺序不变量。绑定到地址之后，发现路径比对的是手里这个 client 自己记下的地址，旧凭证到不了别的地址不再依赖取值顺序，所以我删掉了那条代码注释；测试 E 仍然守着这个结果。

## 4. 行为变化与设计取舍

| 场景 | 修改前 | 修改后 |
|---|---|---|
| 经 `/v1` 的 `saveServer` 改地址，员工凭证早于变更 | `tools/list` 带旧凭证发往新地址 | 两个阶段都不发；`tools/call` 提示重新保存 |
| **手工改配置文件再"刷新"（不盖章）** | 两个阶段都发旧凭证（9.3，已复现） | 两个阶段都不发；改回原地址后无需重新确认 |
| 员工重新保存（值相同也算） | 不适用 | 凭证绑定到此刻配置里的地址并恢复；只恢复本人 |
| 再次变更地址 | 不适用 | 之前保存的（含刚重新保存的）再次失效 |
| 升级前保存的旧凭证（没有地址） | 不适用 | 首次使用要求重新确认一次，重新保存后恢复 |
| 管理员显式写入 `credentialsResetAt` | 地址不变时，早于它的凭证失效 | 同左（时间戳规则保留） |
| 配置不可读 | `tools/list` 照常列出（不过滤停用工具） | 不加载该 server 的工具 |
| 仅修改超时等、未移动地址 | 凭证有效 | 凭证有效 |
| client 没有记录自己的地址（例如被替换的 client） | 不适用 | 不发送凭证 |

凭证只发往它被确认时的地址，不再依赖谁改的配置、有没有盖章：`saveServer`、手工改文件再刷新、重启服务都一样。

取舍：凭证失效时，发现**仍不带凭证列出工具**，与"从未配置凭证"一致，也是 `credentials.test.js` 和 e2e 60 依赖的既有行为；这样模型调用时才能得到"请重新保存凭证"的提示。备选是发现阶段也不列出，更严，但员工看不到原因。若要改请告知。版本边界沿用既有语义：`lastUpdatedAt < credentialsResetAt` 才失效。旧凭证（没有地址）要求重新确认一次，是你选的策略；备选是迁移时按当前地址回填，免打扰，但等于宣布迁移前的凭证都对得上当前地址。升级后第一次使用时，前端文案会写"地址已变更"，对旧数据并不准确（9.6）。

## 5. 影响

| 维度 | 影响 |
|---|---|
| eval | 无模型效果评测。只有工程测试，见第 6 节。没有降阈值、删除或跳过任何测试；为适配新签名更新了 4 个既有测试，没有放宽任何断言 |
| trace | `tool.call` span、指标、调用记录均不变；发现路径无新 span。新增一行服务日志（"凭证不是给当前地址确认的"，含 server 名与用户 id，不含凭证）；配置不可读时多一行"工具未加载"日志 |
| deploy | **多了一条加列迁移**（可空列，旧行为 `NULL`）：`prisma migrate deploy` 由 `env/app/entrypoint.sh` 在启动时执行；无环境变量、启动顺序、部署文件变化。**升级后每位员工需要重新保存一次工具凭证**（你选择的策略）。升级前请按 U12 做迁移前快照 |
| security | 关闭 S1，并关闭 9.3（手工改配置文件再刷新）。**没有关闭**：9.1（批准等待期间改地址）：执行路径用的是调用开始时的快照指纹，发送前比对 client 地址的那一行检查留给"批准后复核"任务 |

## 6. 验证

验证在一次性私有容器里完成，原因与做法见附录 A（共享的 `env/bin/dx` 测的是主工作树，不能用）。

### 6.1 S1：发现与执行一致（在 S1 完成时的树上）

| # | 目的 | 命令（`R` 为附录 A 的运行器） | 被测的树 | 退出码 | 结果 |
|---|---|---|---|---|---|
| 1 | 基线 | `R server/__tests__/utils/MCP server/__tests__/models/userMcpCredential.test.js` | 干净 HEAD | 0 | 8 套件 / 91 项通过 |
| 2 | 新测试须能抓到 S1 | `R server/__tests__/utils/MCP/credentialVersion.test.js` | HEAD 的 `index.js` + 新测试 | 1 | 7 项中 4 项失败（测试 A、C、D、F），3 项通过 |
| 3 | 修复后 | 同上 | S1 完成时的树 | 0 | 7 / 7 通过 |
| 4 | 稳定性 | 同上，一个容器内循环 8 次，每次新 jest 进程 | S1 完成时的树 | 0（8 次） | 每次 7 / 7 |
| 5 | 聚焦回归 | 同 1 | S1 完成时的树 | 0 | 9 套件 / 98 项通过（91 + 7） |
| 6 | 相关套件对照 | `S1_BASE=1 R <15 个相关路径>` 与 `R <同>` | HEAD 对 S1 完成时的树 | 均为 1 | 基线 21 套件 443 项（5 失败）；S1 完成时 22 套件 450 项（同样 5 失败）。只在 S1 完成时的树上失败的用例：无 |
| 7 | 格式 | `R --exec server/node_modules/.bin/prettier --check <两个文件>` | S1 完成时的树 | 0 | 通过 |
| 8 | 仓库 eslint | `R --exec server/node_modules/.bin/eslint server/utils/MCP/index.js` | S1 完成时的树 | 2 | **无法运行**：`context.getFirstTokens is not a function`（`react/display-name`）。对未改动的 `access.js` 同样崩溃，是 ESLint 9.39.3 与已装 `eslint-plugin-react` 的环境问题 |
| 9 | 替代 lint | 仅 `eslint:recommended` 核心规则加 `no-unused-vars`、`no-undef`，`--max-warnings 0`，配置写在容器 `/tmp` | S1 完成时的树 | 0 | 通过 |

第 2 项四个失败点：测试 A 中 `tools/list` 向新地址发出了 `Bearer alice-old-secret`；测试 C、D 中陈旧用户的旧凭证被带上；测试 F 在配置损坏时发现仍返回工具。

### 测试覆盖（`credentialVersion.test.js`）

用真实的 `UserMcpCredential`（内存版 prisma）、真实的 `saveServer`、真实的共享 MCP client 和进程内 streamable MCP server（旧地址 A、新地址 B）；不 mock 版本判断本身。旧凭证用"60 秒前保存"制造，并发重叠用屏障、交错用显式的 deferred，没有固定睡眠。

| 测试 | 阶段 | 内容 |
|---|---|---|
| A | 发现 | 地址变更后 `tools/list` 不带旧凭证但仍列出工具；变更前带凭证（对照）；日志不含凭证 |
| B | 执行 | 会话在变更前加载工具；变更后 `tools/call` 被拒、新旧地址都没收到调用，记录为 `credential_missing` |
| C | 两者 | 重新保存后恢复，且只恢复本人（换值与原值都算）；再次变更地址后再次失效 |
| D | 两者 + 并发 | 5 个用户（2 个已重新保存、2 个陈旧、1 个从未配置）发现同时在途，再各调用两次；逐个请求断言凭证只属于发起它的用户，陈旧与未配置用户的调用不到达服务端 |
| E | 发现 + 竞态 | 发现停在读取凭证时管理员改地址，放行后新地址收不到旧凭证（交错时旧凭证也到不了新地址） |
| F | 两者 | 配置损坏：发现返回 `null`，调用被 `denied` |
| G | 两者 | 只改超时、不移动地址：凭证仍有效 |

测试 B、E、G 在修复前就通过：B 固定既有的执行行为，E 与 G 防止错误的修复方式（过晚取 client、过度拦截）。

### 6.2 9.3 方案 1：凭证绑定到地址（在最终树上）

| # | 目的 | 命令（`R` 为附录 A 的运行器） | 被测的树 | 退出码 | 结果 |
|---|---|---|---|---|---|
| 10 | 新增与更新的测试须能抓到 9.3 | `S1_ROOT=<S1 完成时的源码> R <5 个套件>`（运行器的 `S1_ROOT` 模式，附录 A） | S1 完成时的源码 + 新测试 | 1 | 5 个套件 77 项中 40 项失败。行为层面：手工改配置加刷新的回归用例里，新地址收到了 `Bearer alice-old-secret`；旧数据、client 无指纹、端点绑定与状态的用例同样失败；其余是新函数尚不存在 |
| 11 | 聚焦回归（MCP 全套 + 模型 + 端点） | `R server/__tests__/utils/MCP server/__tests__/models/userMcpCredential.test.js server/__tests__/endpoints/mcpCredentials.test.js` | 最终树 | 0 | 10 套件 / 135 项通过（6.1 的 98 项增加了 37 项） |
| 12 | 相关套件对基线 | `S1_BASE=1 R <15 个相关路径>` 与 `R <同 + 新端点测试>` | HEAD 对最终树 | 均为 1 | 基线 21 套件 443 项（5 失败）；最终 23 套件 487 项（同样 5 失败）。只在最终树失败的用例：无 |
| 13 | 迁移（B.8） | `R --exec sh -c "echo <脚本的 base64> \| base64 -d \| sh"` | 最终树 | 0 | 七项全过：47 个既有迁移 → 写入旧行 → 应用真实的新迁移，旧行为 `NULL`；与 Prisma 自己生成的 SQL 逐字一致；无漂移；生成的 Client 往返 |
| 14 | 真实模型对真实库（B.9） | 同上 | 最终树 | 0 | 真实的 `UserMcpCredential` 对真实的 Prisma Client 与迁移后的 SQLite：旧行需重新确认、保存、`valid` / `needs_reconfirm` / `missing`、重置时间、`statusFor`，全部符合 |
| 15 | 格式 | `R --exec server/node_modules/.bin/prettier --check <14 个文件中的 11 个，逐个传参>` | 最终树 | 0 | 通过。HEAD 上 `credentials.test.js` 本来就不符合 prettier，我只改了那几行 mock，没有重排它 |
| 16 | 核心规则 lint 对基线 | 同第 9 项的最小配置，对同一批 10 个文件分别在 HEAD 与最终树上跑 | HEAD 对最终树 | — | 各 2 条既有问题（`hypervisor` 的 `hasOwnProperty`、`toolCall` 的 `_dropped`），新增 0 条；两个新测试文件 0 条 |

第 10 项的对照把"新测试能抓到 9.3"落到了具体证据上：同一个回归用例，在旧源码上失败于"新地址收到旧凭证"，在新源码上通过。S1 套件里原有的 A 至 G 在旧源码上本来就通过，它们是守护用例。

新增的测试：

| 位置 | 内容 |
|---|---|
| `credentialVersion.test.js`（7 → 11 项） | 原 A 至 G 的凭证改为像真实端点那样绑定到配置里的当前地址。新增：**H** 手工改配置文件加 `reloadMCPServers()`（不盖章）两个阶段都不发旧凭证，改回原地址后恢复；**I** 旧数据（没有地址）要求重新确认一次，重新保存后恢复；**J** client 没有记录地址时不发送凭证；**K** 管理员显式写入重置时间，地址不变时仍使凭证失效 |
| `userMcpCredential.test.js` | `set` 必须带合格的指纹且不存储；重新保存更新指纹与时间；`resolveForUse` 的三个状态、旧数据与 null 指纹、重置时间、不读他人的凭证、缺省抛 `TypeError`；`statusFor` 的指纹比较 |
| `hypervisor.test.js` | 地址指纹：格式、协议与主机名大小写、默认端口、裸地址的斜杠、fragment 被忽略；主机、端口、协议、路径、路径斜杠、查询串各自区分；无可用地址为 `null` |
| `endpoints/mcpCredentials.test.js`（新增，7 项） | `/mcp-credentials` 的处理函数此前没有 jest 覆盖。PUT 绑定当前地址且不回显；手工改地址后 GET 标记需要重新确认，重新保存后清除；旧数据标记需要重新确认；配置读不出来时不保存；地址无法取指纹时拒绝；凭证与地址同时有问题时先报凭证问题；不可持有凭证的服务答 404 |
| 既有测试的更新 | `credentials.test.js` 的 mock 由 `secretFor` 换成 `resolveForUse`；`toolCall.hardening.test.js` 把 `urlHash` 钉进执行路径的 `credentialHeadersFor` 断言；`userMcpCredential.test.js` 的 14 处 `set` 调用补上指纹 |

## 7. 未验证项

- 端到端测试（`tests/e2e` 60、61）、真实 mock-mcp 与界面。它们需要共享的应用栈，按规则不能动。e2e 里也没有"改地址后重新确认"的场景，建议补一个。
- 完整的 `server/__tests__`：单进程（`--maxWorkers=1`）跑到第 61 个套件时 V8 堆耗尽，退出码 134，不作为证据。改为 6.1 第 6 项与 6.2 第 12 项：所有可能引用 MCP 层、凭证模型、agent 加载的路径做基线对照。
- 5 项既有失败不是本次引入：`mcpServers.test.js` 两项 DELETE、`effectiveModel.test.js` 三项。决定性证据是基线（干净 HEAD）上失败集合完全相同。原因据代码与日志判断是容器里的 SQLite 没有迁移：`mcpServers.test.js` 不 mock 凭证模型和 prisma，`deleteServer` 先走真实 prisma 删凭证，失败即 `success:false`，路由返回 400；`effectiveModel.test.js` 的报错是 `workspace_documents` 表不存在。另有 `instanceLease.test.js`（真实 SQLite 并发加 5 秒超时）在受限容器里不稳定，基线失败 2 项加套件清理报错，修复后 1 项，与 MCP 无关。
- jest 里仍是内存版 prisma；真实模型对真实 Prisma Client 与迁移后 SQLite 的行为用 B.9 脚本验证过。没有验证的是：在真实应用栈里经 `env/app/entrypoint.sh` 应用该迁移，以及按 `docs/validation/api-key-upgrade-rehearsal.md` 做一次升级演练；e2e 60、61 在升级后的行为（它们经 PUT 保存凭证，应当自动绑定地址，但我没有运行）。
- 单实例假设；多实例下配置缓存的一致性未涉及。

## 8. 迁移与回滚

有一条加列迁移（可空列，旧行为 `NULL`）。升级需要 `prisma migrate deploy`，容器入口已经会执行；升级前请按 U12 做迁移前快照。升级后每位员工第一次使用工具时会被要求重新保存一次凭证。

回滚：还原本次代码即可。旧代码忽略这一列，列可以留着；**不要删除或修改迁移文件**，Prisma 按文件内容记录已应用迁移的校验和。回滚后 9.3 重新出现，已绑定地址的凭证仍可被旧代码使用。S1 的部分单独回滚：还原 `utils/MCP/index.js` 并删除 `credentialVersion.test.js` 即可，回滚后 S1 重新出现，配置损坏时发现重新放行。

## 9. 发现与契约请求（给 lead）

### 9.1 【中】批准后复核：批准等待期间改地址，`tools/call` 仍把旧凭证发往新地址（已复现）

`toolCall.js` 在审批提示**之前**按旧配置快照解析凭证，审批**之后**才读 `layer.mcps[serverName]`。写操作工具要等用户确认，最长 120 秒；这段时间里管理员改了地址，新 client 已经取代旧 client，旧凭证会被发往新地址。读操作工具按代码推断有同样的窗口（凭证解析与读取 client 之间的几次 `await`），只是毫秒级，没有复现。

谁能触发：能改地址的是持 admin API key 的管理员（`/v1` 接口，这条路径会盖章但拦不住已经在途的调用）。管理员本来读不到员工凭证，这是对外的承诺；他可以在某个员工的写操作审批等待期间改地址，截获这一次的旧凭证。窗口小、一次一个，所以评为中：它打破的是"管理员读不到凭证内容"这条承诺，不是机密性的大面积失守。

复现（临时测试，已删除，未提交）：沿用 `credentialVersion.test.js` 的夹具，把 `readOnlyTools` 设为 `[]`，让 `aibitat.requestToolApproval` 返回 deferred，并给 mock 的 `ToolCallLog` 补 `maskSecrets`；发起调用，等审批发出，调用 `saveServer` 把地址改到 B，再批准。结果：

```text
SCRATCH_RESULT {"moved":true,"handlerText":"caller=c276318f",
  "newAddressReceived":[{"method":"tools/call","userId":"2","auth":"Bearer alice-old-secret"}],
  "oldAddressCalls":0}
```

状态：**未关闭**。9.3 实施之后，关闭它的地址部分只剩一行：`toolCall.js` 在 `callTool` 之前同步比较 `policy.urlHash`（凭证解析所依据的地址）与 `mcp.ckbUrlHash`（client 实际连接的地址），不一致即按 `credential_needs_reconfirm` 拒绝，两个指纹都已具备。授权、停用工具等其他复核（先取 `layer.mcps[serverName]`，再取 `toolPolicy`，再 `authorizeToolCall`）仍属于已规划的"批准后复核"任务。测试用上面的复现，断言新地址收不到 `alice-old-secret`。

### 9.2 【高】开发环境：`env/bin/dx` 在非主工作树里测到的是主工作树的代码

- Colima `ckb` 只挂载主工作树 `company_know_base`（`~/.colima/ckb/colima.yaml` 的 `mounts`）。
- 共享的 `ckb-devbox` 把主工作树挂在 `/workspace`。`dx` 按 compose 项目名 `ckb` 找到这个容器并 `exec`，并把当前目录映射成 `/workspace/...`。
- 因此在 `-wt/*` 工作树里运行 `env/bin/dx ... jest`，实际测的是主工作树的文件。这是我读 `dx` 脚本、`compose.yml` 并用 `docker inspect` 查看挂载得出的结论；为了不触碰共享容器，我没有真的执行 `dx` 来演示。其他角色如果用 `dx` 验证过，结论需要复核。
- 在 VM 里对 `-wt` 路径用 `docker run -v` 会让 Docker 在 VM 内凭空创建空的 root 目录（我踩到了，已清理，见附录 A）。
- **同一个问题此刻正在影响别的角色**：我清理之后，VM 里又出现了 `/Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-reliability/upstream/anything-llm/{node_modules,server/node_modules}` 等共 7 个同样的空 root 目录（含 `company_know_base-wt` 本身，mtime 01:26）。那是 `codex-ckb-reliability` 工作树的路径，不是我造成的，我没有动它；创建者我无法确定，但这个签名说明有进程对该工作树做了同样的挂载。该角色用 `dx` 或 `-v` 得到的测试结果同样需要复核，这些空目录也建议由你或该角色清理。

需要你决策：每个工作树独立的 compose 项目与挂载，或把 `-wt` 路径加入 Colima 挂载，或统一采用附录 A 的 tar 灌入式运行器。这些改动涉及 `env/` 和 VM 配置，不在 S1 范围内。

### 9.3 【中】凭证与地址的绑定只靠时间戳，手工改配置文件再"刷新"会绕过（已复现，**已实施方案 1**）

状态：**已关闭**，实施与验证见附录 B。下面保留发现时的复现与评级依据。

只有 `/v1/mcp-servers/new|update`（`saveServer`）会盖章 `credentialsResetAt`。管理界面没有修改 server 的表单（前端只有刷新、列表、开关、删除，文案是"从配置文件加载"），所以运维改地址的日常做法是手工编辑 `anythingllm_mcp_servers.json`，再点"刷新"（`/mcp-servers/force-reload` → `reloadMCPServers`）。这条路径不盖章；重启服务同理。

谁能触发：能手工改配置文件的是运维（接触存储卷）。运维同时持有 `SIG_KEY`/`SIG_SALT`，本来就能解密库里的凭证，所以这不是越权路径。实际危害是迁移、笔误或指错环境时，员工凭证被静默发往新地址；而计划把 tools-14 记为已由 U6 解决（P3）。也就是说，这是"声称的控制在上游日常做法里不生效"，所以评为中。

复现（临时测试，已删除，未提交；S1 修复已生效）：写配置指向 A、员工凭证 60 秒前保存；手工把配置改成 B，调用 `reloadMCPServers()`，再让该员工发现并调用工具。结果：

```text
SCRATCH2 {"credentialsResetAt":null,
  "newAddressReceived":[{"method":"tools/list","userId":"2","auth":"Bearer alice-old-secret"},
                        {"method":"tools/call","userId":"2","auth":"Bearer alice-old-secret"}],
  "oldAddressReceived":0}
```

S1 让发现与执行一致，但它们共同依赖的版本策略，对这条主流程根本不生效。你选择了方案 1（凭证绑定到数据，需要改共享 Prisma schema），已实施；这个复现已转成回归测试（`credentialVersion.test.js` 的 H），在旧源码上失败于"新地址收到旧凭证"，在新源码上通过。备选的方案 2（旁路状态文件，不改 schema）没有采用。

### 9.4 【低】`credentialsResetAt` 解析失败时按"没有重置"处理

`hypervisor/index.js` 的 `toolPolicy` 对无法解析的 `credentialsResetAt` 返回 `null`，等于关闭时间戳检查（失败放行）。绑定到地址之后，地址变更不再依赖这个字段，它只剩"管理员显式让凭证失效"一个用途，失败放行的影响随之缩小。未改。

### 9.5 【信息】

- U14（凭证加密 v2，计划中、未落地）也改 `models/userMcpCredential.js`，现在这个文件改动更多，后合入的一方要 rebase。U14 的启动迁移必须保留 `lastUpdatedAt` 与 `serverUrlHash`，请加进它的测试清单。U15 更新威胁模型时，tools-14（凭证遗留）的缓解应改写为"凭证绑定到地址"。
- 若按仓库惯例提交，建议一个提交，说明分两点写：`fix(mcp): 工具凭证绑定到 server 地址，发现与调用使用同一套判断（S1、9.3）`。S1 与 9.3 都改了 `utils/MCP/index.js`，拆成两个提交要用 `git add -p`。
- 工作树里有 harness 生成的未跟踪目录 `.omo/`（续跑状态），不是交付物，提交时请排除；`.handoff` 同理。

### 9.6 【信息】前端文案

`credential_needs_reconfirm` 的提示是"{{server}} 的地址已变更，请重新保存你的凭证以确认"（`frontend/src/locales/*/common.js`）。升级后员工第一次使用旧凭证时，地址并没有变，这句话不准确。前端不在我的范围，建议由前端 owner 改成不指明原因，例如"请重新保存你的凭证以确认"。模型看到的英文提示（`toolCall.js`）同样写了"because the server address changed"，我没有改：改它要同步改 `credentialVersion.test.js` 里按这句话断言的几处。

## 附录 A：私有测试运行器与环境副作用

### 做法

共享 `ckb-devbox` 不可用（9.2），所以每次起一个一次性容器：用已构建的 `ckb/devbox:node24` 镜像，把本工作树的相关文件（已跟踪加未跟踪、排除被忽略的）经 `tar` 管道灌进容器的 tmpfs，`node_modules` 以只读方式复用共享命名卷 `ckb_upstream_nm_root`、`ckb_upstream_nm_server`，断网，限制 1.5 GiB 内存与 2 核，降权到 uid 501 后运行 jest。不连 `ckb-net`、不写任何共享卷、不碰应用栈；`DOCKER_CONTEXT=colima-ckb` 只作用于该进程。

`S1_BASE=1` 改用 `git archive HEAD` 作为被测代码，即不含任何工作区改动的基线。`S1_ROOT=<目录>` 改用该目录里的一份源码树，用来把新测试放到旧实现上（6.2 第 10 项）。

```bash
#!/usr/bin/env bash
set -euo pipefail
export DOCKER_CONTEXT=colima-ckb
cd /Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-security
PATHS=(upstream/anything-llm/server upstream/anything-llm/jest.config.cjs upstream/anything-llm/package.json
       upstream/anything-llm/eslint.config.js upstream/anything-llm/.prettierrc)
payload() {
  if [ -n "${S1_ROOT:-}" ]; then tar -C "$S1_ROOT" --no-xattrs -cf - "${PATHS[@]}"
  elif [ "${S1_BASE:-}" = 1 ]; then git archive --format=tar HEAD -- "${PATHS[@]}"
  else COPYFILE_DISABLE=1 git ls-files -z -co --exclude-standard -- "${PATHS[@]}" \
         | COPYFILE_DISABLE=1 tar --null -T - --no-xattrs -cf -
  fi
}
payload | docker run --rm -i --init --network none --security-opt no-new-privileges:true \
  --user 0 --cap-drop ALL --cap-add SETUID --cap-add SETGID --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER \
  --memory "${S1_MEM:-1536m}" --memory-swap "${S1_MEM:-1536m}" --cpus 2 --pids-limit 512 \
  --tmpfs /workspace:rw,exec,size=400m --tmpfs /tmp:rw,exec,size=512m -e S1_WORKERS="${S1_WORKERS:-1}" \
  -v ckb_upstream_nm_root:/workspace/upstream/anything-llm/node_modules:ro \
  -v ckb_upstream_nm_server:/workspace/upstream/anything-llm/server/node_modules:ro \
  ckb/devbox:node24 sh -c '
    set -e
    tar -xf - -C /workspace --no-same-owner
    mkdir -p /tmp/home
    find /workspace /tmp/home -xdev -not -path "*/node_modules" -exec chown 501:501 {} +
    cd /workspace/upstream/anything-llm
    if [ "${1:-}" = "--exec" ]; then shift; exec setpriv --reuid=501 --regid=501 --clear-groups env HOME=/tmp/home CI=true "$@"; fi
    exec setpriv --reuid=501 --regid=501 --clear-groups env HOME=/tmp/home CI=true \
      node node_modules/jest/bin/jest.js --maxWorkers="$S1_WORKERS" "$@"
  ' sh "$@"
```

### 对共享环境造成的副作用与清理

第一次尝试用 `docker run -v <本工作树>:/workspace` 挂载。因为 VM 内没有这个路径，Docker 守护进程在 VM 里自动创建了 7 个空的 root 目录，都在 `/Users/zy/Project/kaifa_1127/` 之下：`company_know_base-wt`、`…/codex-ckb-security`、`…/upstream`、`…/anything-llm`、`…/anything-llm/node_modules`、`…/anything-llm/server`、`…/anything-llm/server/node_modules`。宿主机上的工作树未受影响。我随后用一次性 root 容器，以 `bind-recursive=disabled` 挂载其父目录（先验证了主工作树的子挂载不可见，列出 0 项），逐个 `rmdir`（遇到非空目录会失败，所以不会误删），并确认当时 VM 内 `/Users/zy/Project/kaifa_1127` 下只剩原有的 `company_know_base`。之后我的所有运行都不依赖挂载。其后出现的 `company_know_base-wt/codex-ckb-reliability` 目录不是我造成的，见 9.2。

## 附录 B：9.3 方案 1（凭证绑定到地址）的实施契约

状态：**已实施**（你的答复："我来实施方案 1"，旧凭证"要求重新确认一次"）。下面保留契约原文；B.2a 记录与契约的偏差，B.6 记录验收结果。

### B.1 目标与不变量

凭证只会发往它被确认时所对应的地址。可用的条件是两条同时成立：

1. `row.serverUrlHash` 等于**将要发送它的那个 client 所连接地址**的指纹；
2. 既有的时间戳规则（`lastUpdatedAt >= credentialsResetAt`）通过。

地址指纹是 SHA-256 的小写十六进制。输入是 `new URL(url)` 去掉 `#fragment` 之后的 `href`（协议与主机名规范化、默认端口省略、查询串保留）。库里只存指纹，不存地址。指纹由 `serverUrlHashOf` 一处计算，是否可用的判断集中在 `UserMcpCredential` 的一处，新增的读取方法要求显式传入指纹、缺省即抛错：S1 的根因正是一个可选参数被漏传。

`set()` 绑定的是配置里的当前地址，而发现路径比对的是 client 实际连接的地址，所以"配置已改、尚未刷新"的窗口里不会错发。执行路径要做了 B.2 里 `toolCall.js` 的发送前比较才同样成立；不做的话，这个窗口里执行路径按配置里的地址判断。

### B.2 变更清单

| 文件 | 改动 |
|---|---|
| `server/prisma/schema.prisma`（共享） | `user_mcp_credentials` 在 `lastUpdatedAt` 之后加一行 `  serverUrlHash String?` |
| `server/prisma/migrations/<时间戳>_mcp_credential_url_binding/migration.sql`（新增，共享） | 见 B.3 |
| `server/utils/MCP/hypervisor/index.js` | 新增 `serverUrlHashOf(server)`；`toolPolicy` 返回 `urlHash`；`#startMCPServer` 给 client 记 `ckbUrlHash`（启动时所连地址的指纹） |
| `server/models/userMcpCredential.js` | `set(userId, serverName, credential, { serverUrlHash })` 必须传入并写入。新增 `resolveForUse(userId, serverName, { urlHash, notBefore })`：一次查询返回 `valid`、`missing`、`needs_reconfirm`、`undecryptable` 之一，`urlHash` 缺省抛错。`statusFor` 增加指纹比较。`secretFor` 保持原样，注释写明它不做版本与地址校验，只供 `scripts/backup-app-facts.cjs` 这类维护用途 |
| `server/utils/MCP/access.js` | `credentialHeadersFor(…, { notBefore, urlHash })` 改用 `resolveForUse`，返回里带 `boundUrlHash` |
| `server/utils/MCP/index.js` | 发现路径传 `urlHash: mcp.ckbUrlHash`（用 client 自己的指纹，不是配置里的）。client 没有指纹（例如被 mock）按失配处理：不抛出、不发送凭证 |
| `server/utils/MCP/toolCall.js` | 最小改动：调用 `credentialHeadersFor` 时多传 `urlHash: policy.urlHash`。发送前同步比较 `credential.boundUrlHash` 与 `mcp.ckbUrlHash`、不一致即 `credential_needs_reconfirm` 的检查只有一行，能顺带关闭 9.1 的地址部分，默认**不做**，留给"批准后复核"任务，除非你决定一并做 |
| `server/endpoints/mcpCredentials.js` | PUT：写入 `toolPolicy(name).urlHash`；配置不可读则拒绝保存，沿用现有的 `400 {configured:false, error}` 形态。GET：把各 server 的当前指纹传给 `statusFor`。响应形状不变，前端无需改动 |

`credentialsResetAt` 与 `saveServer` 的盖章保留不动：它仍是管理员显式让凭证失效的手段，与指纹互补。

#### B.2a 实施与契约的偏差

1. `resolveForUse` 只有三个状态：`undecryptable` 并入 `missing`，与现状一致，留给 U14 去定义。
2. `credentialHeadersFor` 的返回里没有 `boundUrlHash`：它等于调用时传入的 `urlHash`，多返回一份没有信息量。
3. PUT 没有给 `toolPolicy` 套 `try/catch`：配置读不出来时，前面的 `credentialServersFor` 读的是同一份数据，已经返回空列表，PUT 先走既有的 404（有测试）。两次读取之间文件被改坏的竞态只会落到既有的 500，不值得为它写一个无法确定性测试的分支。
4. `statusFor` 的新参数是第四个位置参数，而不是选项对象，这样既有调用与测试不用改。
5. `set` 校验指纹格式（64 位小写十六进制），凭证本身的校验仍在前，所以既有的错误文案顺序不变。

### B.3 迁移（已实测）

```sql
-- 员工凭证绑定其确认时所对应的 MCP server 地址（SHA-256 十六进制，不存地址本身）。
-- NULL 表示旧数据：重新保存之前不会被发送。
-- AlterTable
ALTER TABLE "user_mcp_credentials" ADD COLUMN "serverUrlHash" TEXT;
```

在一次性容器的 `/tmp` 里验证，工作树未被触碰。做法与 `tests/e2e/backup-verify.sh` 一致：拷贝 `migrations` 与 schema，把数据源改到临时库。先对候选做过一遍，实施后又用**真实的迁移文件与 schema** 在最终树上重做（6.2 第 13 项，脚本 B.8），两次结果一致。文件与哈希见附录 C。

| 检查 | 结果 |
|---|---|
| 47 个既有迁移 `prisma migrate deploy` 到空库 | 成功 |
| 写入 2 条旧行，再应用真实的新迁移 | 成功；两条旧行的 `serverUrlHash` 为 `NULL`，其余列不变 |
| `prisma migrate diff`（5.3.1）从现有 schema 到加字段后的 schema 生成的 SQL | 与上面的语句逐字一致 |
| `prisma migrate diff --from-migrations … --to-schema-datamodel … --exit-code` | 退出码 0，迁移与 schema 无漂移 |
| 用加字段后的 schema 生成 Prisma Client 并往返 | 旧行读出 `null`；带指纹的 upsert 写入成功；另一条旧行不受影响 |
| 真实模型对真实库（B.9） | 旧行 `needs_reconfirm`；保存后 `valid`；换地址、重置时间在未来为 `needs_reconfirm`；无记录为 `missing`；`statusFor` 符合 |

没有验证：在真实应用栈里经 `env/app/entrypoint.sh` 应用该迁移，以及按 `docs/validation/api-key-upgrade-rehearsal.md` 的做法做一次升级演练。

注意：Prisma 按文件内容记录已应用迁移的校验和，迁移文件一经应用不能再改，注释也不行。时间戳必须晚于 `20261128120000_instance_leases`，并与其他角色新增的迁移错开，建议实施时取集成分支上当时最新值之后。SQLite 的 `ADD COLUMN` 不重建表。

### B.4 已决定

1. **谁实施：我**（你的答复）。
2. **旧行（`serverUrlHash IS NULL`）：要求员工重新确认一次**（你的答复）。升级后所有员工需要重新保存一次工具凭证，界面已有"需要重新确认"的状态。备选是用一个启动任务按当前地址回填，免打扰，但等于宣布"迁移前的所有凭证都是给当前地址的"，而这正是 9.3 要防的失配；还要多一个启动任务。

考虑过但不推荐：把地址指纹并入 U14 认证加密的关联数据，不加列。不用改 schema，但"地址变了"与"密文损坏"会混为一谈，U14 的"无法解密"状态与备份核对（`backup-app-facts.cjs` 的 `undecryptable`）会因此误报。

### B.5 协调事项

- **U14**（工具凭证认证加密并迁移，计划中、未落地）也改 `models/userMcpCredential.js`，并带一个重写 `credential` 列的启动迁移。该迁移必须保留 `lastUpdatedAt` 与 `serverUrlHash`，请把这一条加进 U14 的测试清单。两个任务互不依赖，但改同一个文件，后合入的一方要 rebase。
- **`patches/all.patch`**：阶段 B 的 9 个提交里没有一个更新它，惯例是阶段末统一导出，任务内不要重导（`export-patches.sh` 还依赖共享 devbox）。
- **测试环境**：`env/bin/dx` 在非主工作树测的是主工作树的代码（9.2）。在它修好之前，用附录 A 的运行器，或让实施者在主工作树里做。
- **已更新的既有断言**：`toolCall.hardening.test.js`（`credentialHeadersFor` 的第四个参数现在含 `urlHash`）；`userMcpCredential.test.js`（`set` 的新签名，14 处调用）；`credentials.test.js`（把对 `secretFor` 的 mock 换成 `resolveForUse`）。`identity.test.js` 与 `approvalAudit.test.js` mock 了 `credentialHeadersFor`，签名对它们不变，没有改。

### B.6 验收

1. 把本报告 9.3 的复现转成回归测试并要求它通过：手工改配置、`reloadMCPServers()` 之后，新地址在发现和执行两个阶段都收不到旧凭证。若 `toolCall.js` 做了发送前比较，再把 9.1 的复现也转成回归测试。
2. `credentialVersion.test.js` 的 7 项与聚焦回归的 98 项保持通过（断言按 B.5 更新）。
3. 迁移：B.3 的五项检查在实施后的最终树上重做。
4. 新增端点级 jest 测试：PUT 写入当前地址指纹；配置不可读时拒绝保存；GET 对旧行与失配行返回 `needsReconfirm: true`。目前 `/mcp-credentials` 的处理函数没有 jest 覆盖，只有 e2e 60 间接覆盖。
5. e2e 60、61 通过（需要共享应用栈，我无法运行）。e2e 里没有"改地址后重新确认"的场景，建议补一个。

**验收结果**：1 通过（`credentialVersion.test.js` 的 H：旧源码失败、新源码通过；9.1 的复现没有转成测试，因为 `toolCall.js` 的发送前比较没有做）。2 通过（聚焦回归 98 → 135 项）。3 通过（6.2 第 13 项）。4 通过（`endpoints/mcpCredentials.test.js`，7 项）。5 未验证（需要共享应用栈）。

### B.7 回滚与风险

- **回滚**：加列是纯增量，旧代码忽略它；回滚代码即可，列可以留着。回滚后绑定失效，9.3 重新出现。
- **风险**：默认策略下，升级后所有员工要重新确认一次；配置不可读时 `set()` 拒绝保存；与 U14 争同一个文件。
- **规模**（实际）：11 个已跟踪文件，`git diff` 为 +426/−64（其中 4 个是既有测试），另有 1 个新迁移和 2 个新测试文件。


### B.8 迁移检查脚本（可复用）

6.2 第 13 项就是这个脚本，用**真实的迁移文件与 schema**：先应用除新迁移之外的全部既有迁移，写入旧行，再应用新迁移，之后与 Prisma 自己生成的 SQL 比对、做漂移检查、生成 Client 往返。它在附录 A 的运行器里一次跑完，退出码 0。脚本里的 `@@OLD_SCHEMA_B64@@` 换成基线 schema 的 base64：`git show HEAD:upstream/anything-llm/server/prisma/schema.prisma | base64 | tr -d '\n'`；整个脚本再 base64 之后传入：`R --exec sh -c "echo <脚本的 base64> | base64 -d | sh"`。它只在容器的 `/tmp` 里工作。

```sh
set -eu
S=/workspace/upstream/anything-llm/server
W=/tmp/mig
NEWMIG=20261129120000_mcp_credential_url_binding
rm -rf "$W"; mkdir -p "$W/prisma" "$W/gen"
export CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1 PRISMA_GENERATE_SKIP_AUTOINSTALL=true NODE_PATH="$S/node_modules"
P="node $S/node_modules/prisma/build/index.js"
cd "$S"
echo "@@OLD_SCHEMA_B64@@" | base64 -d | sed "s#file:../storage/anythingllm.db#file:$W/test.db#" > "$W/schema.old.prisma"
sed "s#file:../storage/anythingllm.db#file:$W/test.db#" "$S/prisma/schema.prisma" > "$W/schema.new.prisma"
# 1) 迁移前的状态：除新迁移之外的全部既有迁移，旧 schema
mkdir -p "$W/prisma/migrations"
for d in "$S"/prisma/migrations/*/; do n=$(basename "$d"); [ "$n" = "$NEWMIG" ] || cp -r "$d" "$W/prisma/migrations/"; done
cp "$S/prisma/migrations/migration_lock.toml" "$W/prisma/migrations/"
cp "$W/schema.old.prisma" "$W/prisma/schema.prisma"
echo "== 1) $(ls -d $W/prisma/migrations/*/ | wc -l) existing migrations applied to a fresh DB"
$P migrate deploy --schema "$W/prisma/schema.prisma" 2>&1 | tail -1
echo "== 2) legacy rows written by the OLD code (no serverUrlHash column yet)"
sqlite3 "$W/test.db" "INSERT INTO users (id, username, password) VALUES (9,'alice','x'); INSERT INTO user_mcp_credentials (userId, serverName, credential) VALUES (9,'tickets','enc-alice'),(9,'wiki','enc-alice-wiki');"
echo "== 3) schema validates"
$P validate --schema "$W/schema.new.prisma" 2>&1 | tail -1
echo "== 4) apply the REAL new migration on top of the legacy rows"
cp -r "$S/prisma/migrations/$NEWMIG" "$W/prisma/migrations/"
cp "$W/schema.new.prisma" "$W/prisma/schema.prisma"
$P migrate deploy --schema "$W/prisma/schema.prisma" 2>&1 | tail -1
sqlite3 -header "$W/test.db" "SELECT id,userId,serverName,credential,serverUrlHash FROM user_mcp_credentials;"
echo "== 5) Prisma's own SQL for old->new schema vs the statement in the migration file (comments stripped)"
$P migrate diff --from-schema-datamodel "$W/schema.old.prisma" --to-schema-datamodel "$W/schema.new.prisma" --script | grep -v '^--' | grep -v '^$' > "$W/gen.sql"
grep -v '^--' "$S/prisma/migrations/$NEWMIG/migration.sql" | grep -v '^$' > "$W/file.sql"
if diff "$W/gen.sql" "$W/file.sql" >/dev/null; then echo "identical: $(cat $W/file.sql)"; else echo "DIFFERENT"; diff "$W/gen.sql" "$W/file.sql" || true; fi
echo "== 6) drift: all migrations vs the real schema (exit 0 = identical)"
set +e
$P migrate diff --from-migrations "$S/prisma/migrations" --to-schema-datamodel "$W/schema.new.prisma" --shadow-database-url "file:$W/shadow.db" --exit-code >/dev/null 2>&1
echo "drift exit=$?"
set -e
echo "== 7) generated Prisma Client round-trip against the migrated DB"
sed 's#provider = "prisma-client-js"#provider = "prisma-client-js"\n  output   = "'"$W"'/gen"#' "$W/schema.new.prisma" > "$S/prisma/schema.gen.prisma"
$P generate --schema "$S/prisma/schema.gen.prisma" 2>&1 | grep -E 'Generated|rror' | head -2
node -e '
const { PrismaClient } = require(process.argv[1]);
const prisma = new PrismaClient();
const key = (serverName) => ({ userId_serverName: { userId: 9, serverName } });
(async () => {
  const legacy = await prisma.user_mcp_credentials.findUnique({ where: key("tickets") });
  console.log("legacy row serverUrlHash:", legacy.serverUrlHash);
  const h = "a".repeat(64);
  await prisma.user_mcp_credentials.upsert({ where: key("tickets"), create: { userId: 9, serverName: "tickets", credential: "x", serverUrlHash: h }, update: { credential: "enc2", serverUrlHash: h, lastUpdatedAt: new Date() } });
  const after = await prisma.user_mcp_credentials.findUnique({ where: key("tickets") });
  const other = await prisma.user_mcp_credentials.findUnique({ where: key("wiki") });
  console.log("after re-save:", after.serverUrlHash === h, "| untouched legacy wiki row:", other.serverUrlHash);
  await prisma.$disconnect();
})().catch((e) => { console.error("ROUNDTRIP FAILED:", e.message); process.exit(1); });
' "$W/gen"
```

### B.9 真实模型对真实库的检查（可复用）

6.2 第 14 项。jest 里用的是内存版 prisma，这个脚本补上缺口：对真实迁移后的 SQLite，用真实生成的 Prisma Client 直接调用真实的 `UserMcpCredential`。传入方式同 B.8。

```sh
set -eu
S=/workspace/upstream/anything-llm/server
W=/tmp/real
rm -rf "$W"; mkdir -p "$W/prisma" "$W/gen"
export CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1 PRISMA_GENERATE_SKIP_AUTOINSTALL=true NODE_PATH="$S/node_modules"
P="node $S/node_modules/prisma/build/index.js"
cd "$S"
# 真实的 schema 与全部迁移（含新迁移），数据源改到临时库
cp -r "$S/prisma/migrations" "$W/prisma/"
sed "s#file:../storage/anythingllm.db#file:$W/test.db#" "$S/prisma/schema.prisma" > "$W/prisma/schema.prisma"
$P migrate deploy --schema "$W/prisma/schema.prisma" 2>&1 | tail -1
# 旧代码写过的行：没有地址指纹
sqlite3 "$W/test.db" "INSERT INTO users (id, username, password) VALUES (9,'alice','x'),(10,'bob','x'); INSERT INTO user_mcp_credentials (userId, serverName, credential) VALUES (9,'tickets','garbage-legacy-ciphertext'),(9,'wiki','garbage-legacy-ciphertext');"
sed 's#provider = "prisma-client-js"#provider = "prisma-client-js"\n  output   = "'"$W"'/gen"#' "$W/prisma/schema.prisma" > "$S/prisma/schema.gen.prisma"
$P generate --schema "$S/prisma/schema.gen.prisma" 2>&1 | grep -E 'Generated|rror' | head -2
export SIG_KEY=real-db-check-signing-key SIG_SALT=real-db-check-signing-salt
node -e '
const assert = require("assert");
const { PrismaClient } = require(process.argv[1]);
const client = new PrismaClient();
// 让模型用真实生成的 Client（与应用启动时 prisma generate 的结果等价）
const idx = require.resolve("/workspace/upstream/anything-llm/server/utils/prisma/index.js");
require.cache[idx] = { id: idx, filename: idx, loaded: true, exports: client };
const { UserMcpCredential } = require("/workspace/upstream/anything-llm/server/models/userMcpCredential");
const A = "a".repeat(64), B = "b".repeat(64);
const state = async (u, s, urlHash, notBefore = null) => (await UserMcpCredential.resolveForUse(u, s, { urlHash, notBefore })).state;
(async () => {
  console.log("legacy row (NULL hash)           ->", await state(9, "tickets", A));
  assert.strictEqual(await state(9, "tickets", A), "needs_reconfirm");
  console.log("set() without an address         ->", JSON.stringify(await UserMcpCredential.set(9, "tickets", "alice-token", {})));
  console.log("set() bound to A                 ->", JSON.stringify(await UserMcpCredential.set(9, "tickets", "alice-token", { serverUrlHash: A })));
  const ok = await UserMcpCredential.resolveForUse(9, "tickets", { urlHash: A, notBefore: null });
  console.log("resolve at A                      ->", ok.state, "| secret ok:", ok.secret === "alice-token");
  assert.deepStrictEqual(ok, { state: "valid", secret: "alice-token" });
  console.log("resolve at B (address changed)    ->", await state(9, "tickets", B));
  assert.strictEqual(await state(9, "tickets", B), "needs_reconfirm");
  console.log("resolve at A, reset in the future ->", await state(9, "tickets", A, new Date(Date.now() + 60000)));
  assert.strictEqual(await state(9, "tickets", A, new Date(Date.now() + 60000)), "needs_reconfirm");
  console.log("resolve at A, reset in the past   ->", await state(9, "tickets", A, new Date(Date.now() - 60000)));
  assert.strictEqual(await state(9, "tickets", A, new Date(Date.now() - 60000)), "valid");
  console.log("other legacy row (wiki) untouched ->", await state(9, "wiki", A));
  assert.strictEqual(await state(9, "wiki", A), "needs_reconfirm");
  console.log("another user, no row              ->", await state(10, "tickets", A));
  assert.strictEqual(await state(10, "tickets", A), "missing");
  const st = await UserMcpCredential.statusFor(9, ["tickets", "wiki", "nope"], new Map(), new Map([["tickets", A], ["wiki", A], ["nope", A]]));
  console.log("statusFor                         ->", JSON.stringify(st.map(({ serverName, configured, needsReconfirm }) => [serverName, configured, needsReconfirm])));
  assert.deepStrictEqual(st.map((x) => [x.serverName, x.configured, x.needsReconfirm]), [["tickets", true, false], ["wiki", true, true], ["nope", false, false]]);
  assert.ok(!JSON.stringify(st).includes("alice-token"));
  console.log("ALL REAL-DB CHECKS PASSED");
  await client.$disconnect();
})().catch((e) => { console.error("REAL-DB CHECK FAILED:", e.message); process.exit(1); });
' "$W/gen"
```

## 附录 C：最终树的受测文件

基线 `63b1f80`，未提交。哈希为 sha256 的前 8 位与后 5 位。已跟踪文件的 `git diff` sha256 为 `58ef14b3…cdde`。

| 文件（`upstream/anything-llm/` 之下） | sha256 | 状态 |
|---|---|---|
| `server/__tests__/endpoints/mcpCredentials.test.js` | c72decf2…46cdc | 新增 |
| `server/__tests__/models/userMcpCredential.test.js` | c228afdc…a7007 | 修改 |
| `server/__tests__/utils/MCP/credentialVersion.test.js` | 97cc02f4…45fc8 | 新增 |
| `server/__tests__/utils/MCP/credentials.test.js` | fe1bf815…8978a | 修改 |
| `server/__tests__/utils/MCP/hypervisor.test.js` | 3b8f4796…27684 | 修改 |
| `server/__tests__/utils/MCP/toolCall.hardening.test.js` | b530bae1…608b9 | 修改 |
| `server/endpoints/mcpCredentials.js` | 3cc566d7…e9e4f | 修改 |
| `server/models/userMcpCredential.js` | 41ce5e65…e414c | 修改 |
| `server/prisma/migrations/20261129120000_mcp_credential_url_binding/migration.sql` | caa2bb34…30558 | 新增 |
| `server/prisma/schema.prisma` | 746dea97…34d60 | 修改（共享） |
| `server/utils/MCP/access.js` | 554cdb49…fd9f9 | 修改 |
| `server/utils/MCP/hypervisor/index.js` | 1d7ec592…f4d2f | 修改 |
| `server/utils/MCP/index.js` | 6d98f0b5…e1e0d | 修改 |
| `server/utils/MCP/toolCall.js` | 762d18e4…3f330 | 修改 |

另有本报告 `docs/handoffs/S1-security.md`（新增）。
