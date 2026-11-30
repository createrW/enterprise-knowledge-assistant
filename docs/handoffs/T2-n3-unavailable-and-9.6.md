# T2（security）：N3 与 9.6

| 项 | 内容 |
|---|---|
| 任务 | **N3**：`GET /mcp-credentials` 在服务的 MCP 配置不可用时把它显示成"已配置"，响应新增 `unavailable`。**9.6**：给模型的提示不再断言"地址已变更"，那句话对没有地址指纹的旧凭证是假的 |
| 角色 / 工作树 / 分支 | 安全实现者 · `/Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-security` · `fix/n3-credential-unavailable`（从基线新建；`codex/ckb-security-post-approval-recheck` 已合入主干，没有再用） |
| 基线 | `687cc1645ad6c423f5e37f86f74a5bb4770e164f` |
| 实现提交 | **A（N3）`1364ad42d6d1c79af7f2b7823363f5f04ee91b70`**，2 个文件，+109/−21。**B（9.6）`4c00d3d324d8f7998dfa68c6cc4255888ed4930d`**，2 个文件，+4/−8。两者互不依赖。本报告由第三个纯文档提交带入，那个提交只改 `docs/handoffs/`，`upstream/` 下与 B 逐字节相同 |
| 受测状态 | 第 6 节第 9–18 项在两个固定 SHA 本身（`git archive`，不含工作区）上取得；第 19 项取自与 `<B>` 逐字节相同的工作树副本；第 1–8 项是基线与提交前的工作树，提交内容与当时验证过的文件逐字节相同（提交脚本按哈希核对前置条件） |
| 结论 | **两项都已完成并提交。最终响应字段名是 `unavailable`**（布尔，每一项都有），见第 1 节。`configured` 与 `needsReconfirm` 的含义没有变。前端还没改，按第 1.4 节改 |

## 1. 响应契约（前端照这一节改）

### 1.1 最终字段

`GET /mcp-credentials` → `200 { "servers": [ <item>, ... ] }`，每个 `<item>`：

| 字段 | 类型 | 取值与含义 |
|---|---|---|
| `serverName` | string | 服务名，不变 |
| `configured` | boolean | 员工是否存了凭证。**含义不变** |
| `needsReconfirm` | boolean | 已存的凭证需要重新确认：早于重置时间、不是给当前地址确认的、旧数据没有地址。**含义不变** |
| `updatedAt` | string（ISO）或 `null` | 凭证保存时间，没存为 `null`。不变 |
| **`unavailable`** | boolean，**新增，始终存在** | `true`：这个服务的 MCP 配置此刻读不出来，它的工具调用会被 `mcp_config_unavailable` 拒绝。`false`：配置可读 |

`unavailable` 为 `true` 时，`needsReconfirm` 一定是 `false`：读不到配置就没有可比较的地址与时间，无从判断，不等于"不需要"；`configured` 只表示是否存了凭证。所以**前端必须先看 `unavailable`**，不能再用 `configured && !needsReconfirm` 直接渲染绿色。

### 1.2 逐字样本

在分支顶端的树上，一次性容器里把真实响应原样打印出来（第 6 节第 19 项，`updatedAt` 是测试里的当前时间）：

```text
可用，已配置      {"servers":[{"serverName":"tickets","configured":true,"needsReconfirm":false,"updatedAt":"2026-11-30T07:56:18.006Z","unavailable":false}]}
可用，需重新确认  {"servers":[{"serverName":"tickets","configured":true,"needsReconfirm":true,"updatedAt":"2026-11-30T07:56:18.030Z","unavailable":false}]}
可用，未配置      {"servers":[{"serverName":"tickets","configured":false,"needsReconfirm":false,"updatedAt":null,"unavailable":false}]}
不可用，已存凭证  {"servers":[{"serverName":"tickets","configured":true,"needsReconfirm":false,"updatedAt":"2026-11-30T07:56:18.197Z","unavailable":true}]}
两个服务，wiki 的配置在请求中途被删
                  {"servers":[{"serverName":"tickets","configured":true,"needsReconfirm":false,"updatedAt":"2026-11-30T07:56:18.244Z","unavailable":false},{"serverName":"wiki","configured":false,"needsReconfirm":false,"updatedAt":null,"unavailable":true}]}
配置从一开始就读不出来
                  {"servers":[]}
```

### 1.3 渲染对照

| `unavailable` | `configured` | `needsReconfirm` | 现在的渲染 | 应有的渲染 |
|---|---|---|---|---|
| false | true | false | 绿色"已配置" | 不变 |
| false | true | true | 琥珀色"需要重新确认" | 不变 |
| false | false | false | 琥珀色"未配置" | 不变 |
| **true** | true 或 false | false | 绿色"已配置"或琥珀色"未配置"，对一个调用必被拒绝的服务有误导 | 显示 `t("tool_credentials.unavailable")`，不用绿色 |

### 1.4 前端要改的位置

1. `frontend/src/components/UserMenu/AccountModal/index.jsx:455` 起的列表渲染：解构里加 `unavailable`，标签优先级 `unavailable` → `needsReconfirm` → `configured` → 未配置，`unavailable` 时徽章不用绿色。
2. 同一处的按钮（约 484–497 行）：`unavailable` 时"设置/替换"此刻会失败，可以隐藏或禁用；"删除"不读配置，仍然可用。配置从一开始读不出来时 PUT 返回 404；请求中途配置变化时 PUT 返回 500，这一条是按代码推断的，没有单独跑。要不要隐藏按钮由前端决定。
3. `frontend/src/models/mcpCredentials.js:22` 的 JSDoc 加 `unavailable: boolean`。
4. i18n 复用 `tool_credentials.unavailable`：zh「服务暂不可用」、zh_TW「服務暫時無法使用」已存在。en 的这一条是小写从句 `the service is temporarily unavailable`，原本给 "Save failed: {{error}}" 用，当徽章显示会别扭，是否另加一条徽章专用的 key 由前端定。
5. **9.6 的前端文案**：`credential_needs_reconfirm` 有三处真实译文都写了"地址变更"：`locales/zh/common.js:378-379`、`locales/en/common.js:401-402`、`locales/zh_TW/common.js:2180-2181`。其余 29 种语言是 `null` 占位，不用改。建议去掉原因：zh「请重新保存你的 {{server}} 凭证以确认，然后重试。」· en `Save your {{server}} credential again to confirm it, then retry.` · zh_TW「請重新儲存你的 {{server}} 憑證以確認，然後重試。」。`tool_credentials.needs_reconfirm`（「需要重新确认」等）本来就没写原因，不用改。

### 1.5 两个容易误解的点

- **`unavailable` 在两处是两个信号。** 写路径里（`McpCredentials.set/remove` 的返回值，`AccountModal` 约 377–414 行）它是前端对"网关错误或网络失败、没拿到 JSON 回答"自己生成的标记。列表里它是服务端按服务给出的"配置不可用"。同名，也用同一条文案，但来源不同，不要共用一个状态变量。
- **配置从一开始就读不出来时，列表是空的，不是 `unavailable: true`。** `credentialServersFor` 读不到配置就返回空列表，所以响应是 `{"servers":[]}`（上面最后一行，实测），前端看到的是空状态。这是既有行为，没改。`unavailable: true` 出现在配置于同一次请求中途变化的情况下（服务被删、文件被改坏），窗口是 `credentialServersFor` 读完配置之后的那次异步等待。若要让"持续读不出来"也显式提示，需要另一个契约（比如顶层字段），这次没有做。

## 2. N3：根因与改动

**根因**（基线 `mcpCredentials.js:35-42`）：`GET` 先 `credentialServersFor(user)` 读配置列出服务，其中有一次 `await Workspace.whereWithUser`；随后逐个 `layer.toolPolicy(name)`。配置读取带缓存，键是文件的 `mtime:size`。这次异步等待期间配置变化，后面的 `toolPolicy` 重新解析并抛 `McpConfigUnavailableError`，被空 catch 吞掉：这个服务没有进入 `resets` 与 `urlHashes`，`statusFor` 对没有条目的服务不比较，一行已存的凭证就成了 `configured: true, needsReconfirm: false`，界面画成绿色。而同一个异常在 `toolCall.js` 里是 `denied / mcp_config_unavailable`。

**改动**（只有 `endpoints/mcpCredentials.js`，`statusFor` 没有动）：catch 里把服务名记进一个集合，响应里每一项并入 `unavailable: unavailable.has(serverName)`。任何异常都按不可用处理，与调用路径一致（`toolCall.js:219` 与 `utils/MCP/index.js:120` 同样不区分异常类型）。

**影响面核对**：`toolPolicy(` 在服务端共 4 个调用点，只有 GET 这一处静默吞异常。工具发现（`index.js`）记日志并不加载；工具调用（`toolCall.js`）按 `denied` 处理；PUT 没有 try/catch，落到外层的 500。`/mcp-credentials` 的消费者只有前端的 `McpCredentials`；`demo/seed.mjs` 与 `eval/lib/stack.mjs` 只用 PUT。e2e 60 读 GET 时只取 `serverName` 与 `configured`，多一个字段不影响它。

**测试**（`__tests__/endpoints/mcpCredentials.test.js`，7 → 10 项）：真实的 layer、真实的配置文件、真实的 `credentialServersFor`；不 mock `toolPolicy`。在 `Workspace.whereWithUser` 这个 await 里改配置文件，模拟请求处理到一半时配置变化。新增 3 项：配置文件停止可解析、服务被从配置里删掉（两项共用 `it.each`，断言 `configured: true, needsReconfirm: false, unavailable: true`，且响应里没有凭证值）；两个服务里只有 `wiki` 的配置消失，只有它被标记。既有的 2 个用例里共 4 处 GET 断言补了 `unavailable: false`，用来固定"字段始终存在"与"`needsReconfirm: true` 不等于不可用"。

## 3. 9.6：提示文案

**问题**：升级后没有地址指纹的旧凭证（`serverUrlHash` 为 NULL）也走"需要重新确认"，这时 server 地址并没有变。修复前，旧凭证、地址从未变过的场景里，模型收到（第 6 节第 6 项）：

```text
The tool tickets:whoami needs the user's credential for tickets, which must be confirmed again because the server address changed. Tell the user to save it again in their account settings (Tool credentials) and then try again.
```

**改动**（`utils/MCP/toolCall.js`，两处模板字符串各去掉一个从句）：`error` 与 `text` 都不再说原因，只说凭证需要重新确认、让用户在账户设置里重新保存。这对地址变更、旧数据、管理员重置三种成因都成立。修复后同一场景（第 7 项）：

```text
The tool tickets:whoami needs the user's credential for tickets, which must be confirmed again. Tell the user to save it again in their account settings (Tool credentials) and then try again.
```

`reasonCode: credential_needs_reconfirm` 与 `status: credential_missing` 没有变。server 目录里已没有 "because the server address changed" 的残留。

**测试同步**：`credentialVersion.test.js` 里按整句断言的两处（原第 391、710 行）改成 `/must be confirmed again/`，与该文件另外 6 处断言一致；区分"需要重新确认"与"未配置"（`/needs the user's own credential/`）的部分保留。**这是放宽了两处断言**，是你要求的同步改动；放宽后它们在旧文案上同样通过（第 8 项），也就是说这是纯文案改动，没有红，也没有新增钉死措辞的断言。

**没有做**：前端文案（第 1.4 节第 5 条，交前端）；让 `resolveForUse` 返回成因、按成因给不同提示，改动范围更大，不在这次要求里。

## 4. 行为变化

| 场景 | 修改前 | 修改后 |
|---|---|---|
| 配置在 GET 处理中途读不出来（文件改坏或服务被删） | 该服务 `configured: true`（有凭证）或 `false`（没有），没有任何不可用标记，界面画成绿色"已配置"或"未配置" | `unavailable: true`；`configured` 与 `needsReconfirm` 的取值与以前相同 |
| 配置可读的服务 | 无 `unavailable` 字段 | `unavailable: false`，其余不变 |
| 配置从一开始就读不出来 | `{"servers":[]}` | 不变 |
| 旧凭证（无地址指纹）被工具调用拒绝时模型收到的提示 | 说"because the server address changed" | 只说需要重新确认 |
| 工具调用记录里该情形的 `error` 文本 | `…must be confirmed again because the server address changed.` | `…must be confirmed again.`（只影响此后新写的记录，历史记录不改） |

## 5. 影响

| 维度 | 影响 |
|---|---|
| eval | 无模型效果评测，只有工程测试，见第 6 节。没有降阈值、删除或跳过测试。放宽了两处断言，见第 3 节 |
| trace | 无新 span、指标、日志。调用记录的 `error` 文本在上表的情形下措辞变化，历史记录不动 |
| deploy | 无 schema、迁移、环境变量、部署文件变化 |
| security | 界面不再把一个调用必被拒绝的服务显示成可用；发给谁、发什么没有变。响应里没有凭证值（新用例断言了这一点） |

## 6. 验证

在一次性私有容器里完成，运行器与原因见 `S1-security.md` 附录 A（共享的 `env/bin/dx` 测的是主工作树）。`R` 是该运行器；`<A>`、`<B>` 是上面的完整 SHA；未写 `S1_REV` 或 `S1_ROOT` 时，被测的是工作树里的文件。24 个相关套件的清单见附录。

| # | 目的 | 命令（均带 `S1_WORKERS=2 S1_MEM=2560m`，除非另写） | 被测的树 | 退出码 | 结果 |
|---|---|---|---|---|---|
| 1 | 基线 | `S1_DB=1 S1_REV=687cc16… R <24 个套件>` | 基线 | 0 | 24/24 套件，566 项 |
| 2 | A 先红 | `R --verbose server/__tests__/endpoints/mcpCredentials.test.js` | 基线端点 + 更新与新增的测试 | 1 | 10 项中 5 失败、5 通过。失败项是 3 条新用例和 2 条补了 `unavailable: false` 的既有用例；收到的是 `configured: true, needsReconfirm: false` 且没有 `unavailable`，正是症状 |
| 3 | A 转绿 | 同 2 | 修复后工作树 | 0 | 10/10（按 prettier 重排后又跑一次，同样 10/10） |
| 4 | 变异：任一服务失败就把全部标为不可用 | `S1_ROOT=<副本> R --verbose <同 2>` | 变异副本 | 1 | 1 项失败：只标记配置消失的那个服务 |
| 5 | 变异：把不可用服务的 `configured` 改成 false | 同 4 | 变异副本 | 1 | 2 项失败：两条单服务用例 |
| 6 | 9.6 复现（不入库的 scratch） | `S1_ROOT=<副本> S1_WORKERS=1 R -t "asks once for data saved before address binding existed" server/__tests__/utils/MCP/credentialVersion.test.js`，副本里在该用例多打印一次工具调用文本 | A 的树（`toolCall.js` 未改） | 0 | 文本含 "because the server address changed"，而地址从未变过 |
| 7 | 同一仪器，修复后 | 同 6 | 修复后工作树 | 0 | 不再含原因 |
| 8 | 同步后的断言在旧文案上 | `R server/__tests__/utils/MCP/credentialVersion.test.js server/__tests__/utils/MCP/toolCall.hardening.test.js` | A 的树 + 改了断言的测试 | 0 | 2 套件 32 项通过 |
| 9 | A：新用例 | `S1_REV=<A> R --verbose server/__tests__/endpoints/mcpCredentials.test.js` | `<A>` | 0 | 10/10 |
| 10 | A：相关套件 | `S1_DB=1 S1_REV=<A> R <24 个套件>` | `<A>` | 0 | 24/24 套件，569 项（基线 566，多出的 3 项是新用例） |
| 11 | A：稳定性 | `S1_WORKERS=1 S1_REV=<A> R --exec sh -c '<循环 8 次，每次新的 jest --maxWorkers=1>'` | `<A>` | 0（8 次） | 每次 10/10 |
| 12 | A：格式与核心规则 lint | `S1_REV=<A> R --exec …/prettier --check <两个文件>`；容器 `/tmp` 里的最小 flat 配置（`eslint:recommended`，`--max-warnings 0`）对同样两个文件 | `<A>` | 0 / 0 | 通过；0 问题 |
| 13 | B：三个相关测试文件 | `S1_REV=<B> R --verbose mcpCredentials.test.js credentialVersion.test.js toolCall.hardening.test.js` | `<B>`（分支顶端） | 0 | 3 套件 42 项 |
| 14 | B：相关套件 | `S1_DB=1 S1_REV=<B> R <24 个套件>` | `<B>` | 0 | 24/24 套件，569 项 |
| 15 | B：稳定性 | 同 11，三个文件 | `<B>` | 0（8 次） | 每次 42/42 |
| 16 | B：格式 | `S1_REV=<B> R --exec …/prettier --check <四个文件>` | `<B>` | 0 | 通过 |
| 17 | B：核心规则 lint | 同 12，四个文件 | `<B>` | 1 | 1 条：`toolCall.js:66` 的 `_dropped` 未使用，是基线上就有的 |
| 18 | 基线的核心规则 lint | 同 17，加 `S1_REV=687cc16…` | 基线 | 1 | 同样的 1 条，新增 0 条 |
| 19 | 响应取样（不入库） | `S1_ROOT=<副本> S1_WORKERS=1 R server/__tests__/endpoints/mcpCredentials.test.js`，副本里在若干用例后原样打印 GET 响应 | `<B>` 的树 | 0 | 第 1.2 节的样本 |

提交前，测试文件的 prettier 检查报过一次（`it.each` 第一行超过 80 列），已按 prettier 的输出重排，之后 `--check` 通过。对每次提交，提交脚本先核对分支、HEAD、暂存区、两个文件的哈希与"只改了这两个文件"，不满足就不提交。

## 7. 未验证项

- 端到端 60、61：需要共享应用栈，按规则不能动。静态核对过 e2e 60 对 GET 的读取方式（只取 `serverName` 与 `configured`），多一个字段不影响它。端到端里没有"请求中途配置变化"的场景，要造这个场景得改共享栈里的配置文件，不安全。
- 竞态是用"在 `Workspace.whereWithUser` 的 await 里改真实配置文件"来模拟的，不是真正的并发请求。
- 前端没有改，也没有在浏览器里看过 `unavailable` 的渲染。
- 完整的 `server/__tests__` 没有跑，只跑了与这两处改动相邻的 24 个套件，并与基线对照。
- PUT 在请求中途配置变化时返回 500，按代码推断，没有单独跑。
- 仓库规定的结构化收尾（`spec-first internal verification-run-summary record` 与 `honest-closeout validate`）没有做：这台机器上找不到 `spec-first` 命令（`command -v spec-first` 无输出）。`verification_run_summary_ref: null`，原因 `missing_dependency: spec-first`，不给出该工具才能给出的结论。
- `patches/all.patch` 没有重导：改动落在 `upstream/anything-llm/` 下，它在 b620d64 之后再次过期。按惯例阶段末由 integrate 统一导出；`scripts/export-patches.sh` 还依赖共享 devbox。按 platform 的文档，`all.patch` 过期会让 CI 的 `patches` 作业失败。

## 8. 迁移与回滚

没有迁移。A、B 互不依赖，可以分别回滚：`git revert 1364ad42d6d1c79af7f2b7823363f5f04ee91b70` 或 `git revert 4c00d3d324d8f7998dfa68c6cc4255888ed4930d`。回滚 A 后 N3 重新出现，响应里没有 `unavailable`；前端若按真值判断这个字段，读到 `undefined` 就按可用处理。回滚 B 后提示又会声称地址变更。

## 9. 交接

- **frontend**：第 1 节，尤其是 1.4 与 1.5。
- **integrate**：A、B 可分别合入，不涉及 schema 与迁移。合并后 `patches/all.patch` 需要重导。`CHANGELOG.md` 没有改，需要的话可参考一句："账户设置里的工具凭证状态新增 `unavailable`，配置读不出来的服务不再显示为已配置；给模型的重新确认提示不再声称地址变更"。冲突热点：`toolCall.js`（计划 U26 也要改它）、`credentialVersion.test.js`。
- **platform**：无 CI 或环境改动。
- **HANDOFF.md**：读取时（v3）里没有 T2 或 N3 的任务卡，本次的依据是你的任务说明。没有在 `company_know_base` 里执行任何命令，只经本工作树的 `.handoff` 符号链接只读 grep 过 HANDOFF.md。

## 10. 调试收尾块

```text
## Debug Summary
Problem: GET /mcp-credentials 在服务的 MCP 配置不可用时把它显示成已配置（N3）；给模型的重新确认提示对旧凭证声称"地址已变更"（9.6）。
Root Cause: N3 在基线 mcpCredentials.js:35-42，空 catch 吞掉 toolPolicy 的异常，statusFor 对没有条目的服务不比较；触发链见第 2 节，已用真实 layer 与真实配置文件复现。9.6 在基线 toolCall.js:261、267，needsReconfirm 的两个成因（地址不符、旧数据）共用一句只对前者成立的文案；复现见第 6 节第 6 项。
Target Repo / Scenario: 本工作树（单仓库）；唯一的降级是 spec-first 命令缺失。
Recommended Tests: 第 2 节所列 3 条新用例与 3 处补强的断言（已添加）；9.6 为纯文案，不新增钉死措辞的断言。
Fix: 提交 A、B，见头部表。
Prevention: 端点测试固定了 unavailable 的粒度与 configured / needsReconfirm 的不变，两个变异检查证明用例咬得住。
verification_run_summary_ref: null（missing_dependency: spec-first）
honest_closeout_verdict: 未生成（同上）；命令与退出码见第 6 节
claim_limitations: 见第 7 节
Confidence: 高（N3 的症状在真实触发链上复现，修复后消失，变异检查通过；9.6 的前后文本已取样）

## Post-Fix Quality
Scope: 仅此分支的两个修复（基线 687cc16）
Simplify: 跳过。A 在一个生产文件里 14 行改动（含注释），B 是两个字符串各去一个从句，没有新增 helper 或抽象
Review: 逐行自查（targeted manual）；没有派发独立评审，因为没有得到派发 worker 的授权
Residuals: 无
Re-verification: 固定 SHA 之后没有再改过代码
Commit / Landing: 已按要求提交（A、B 与本报告），没有 push，没有合并
```

## 附录：24 个相关套件（相对 `server/__tests__/`）

```text
endpoints/api/adminAudit.test.js                       endpoints/api/mcpServers.test.js
endpoints/api/routeAccessInventory.test.js             endpoints/api/toolCallLogs.test.js
endpoints/mcpCredentials.test.js                       models/toolCallLog.test.js
models/userMcpCredential.test.js                       models/workspace.test.js
utils/AiProviders/embeddedLemonade/agentProvider.test.js
utils/MCP/approvalAudit.test.js                        utils/MCP/configHardening.test.js
utils/MCP/credentialVersion.test.js                    utils/MCP/credentials.test.js
utils/MCP/hypervisor.test.js                           utils/MCP/identity.test.js
utils/MCP/index.test.js                                utils/MCP/toolCall.hardening.test.js
utils/agents/aibitat/plugins/httpSocketApproval.test.js
utils/agents/aibitat/plugins/websocket.test.js
utils/agents/aibitat/providers/helpers/dereferenceSchema.test.js
utils/agents/defaults.test.js                          utils/agents/imported.test.js
utils/middleware/apiAccess.malformed.test.js           utils/security/redact.test.js
```
