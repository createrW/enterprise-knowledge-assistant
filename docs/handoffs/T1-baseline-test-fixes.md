---
title: 基线既有测试失败修复（CI unit/patches 一直红）— 交付报告
role: reliability（codex-ckb-reliability）
branch: fix/baseline-test-failures
baseline_sha: 687cc16（feat/v0.2.0-production-readiness）
implementation_commit: 9363112f7ad0b30fe33ccae8654fb2d9171ca9e3（本分支，未 push、未合并）
status: 已实现并验证
---

## 0. 前提确认（用户要求先验证再动手）

用户指出：我在 `codex/ckb-reliability` 分支上独立做的 N1 修复（`aefbccd`）在 `687cc16` 上作废——按"最近一次迁移"做 `case` 分发，而 `687cc16` 上最近一次迁移是 security 的 `20261129200000_mcp_credential_url_binding`，会落到 `*)` 分支直接报错。

核实结果：属实。`687cc16` 的 `prisma/migrations/` 目录最后一项确实是 `20261129200000_mcp_credential_url_binding`（我自己的 `20261129190000_document_index_jobs_error_classification` 排在它前面），而 `aefbccd` 的 `case` 只认识 `*_instance_leases` 与 `*_document_index_jobs_error_classification` 两个分支。integrate 在 `e448659` 用的是另一种做法：不挑"最新那次"，直接按名字定位 `instance_leases`（它只新建一张表，可以干净撤销），不管它是不是当前最新，保留它之后的迁移记录不动——这个设计不需要随每次新迁移扩展分支，已随 `687cc16` 合入并通过 CI。`e448659` 已经在 `687cc16` 的 `tests/e2e/backup-restore.sh` 里，我的 `aefbccd` 没有带到这个分支（`git switch -c fix/baseline-test-failures 687cc16` 之后 grep 确认）。

## 1. 问题

两个测试在基线 `63b1f80` 与本次基线 `687cc16` 上都失败，让 CI 的 unit 与 patches 作业一直红：

- `server/__tests__/endpoints/api/mcpServers.test.js` › `DELETE /v1/mcp-servers/:name` › `allows re-adding a deleted name`
- `server/__tests__/utils/chats/effectiveModel.test.js` › 整个套件加载失败

## 2. 根因（已验证，不是推测）

两者同属一类：测试走到真实 `utils/prisma`（真实 `PrismaClient`），但干净环境里没有已迁移的 SQLite 库。

`server/prisma/schema.prisma` 的 `datasource` 块把 url 写成字面量 `"file:../storage/anythingllm.db"`（不是 `env("DATABASE_URL")`），`server/utils/prisma/index.js` 直接 `new PrismaClient({...})`，没有任何覆盖。这意味着这个相对路径在**生成 Prisma Client 时**被解析固定，运行时无法用环境变量改它（Prisma 5.3.1 的 CLI `migrate deploy --url` 覆盖要 7.2.0 以上才有）。真实、已迁移的库只会出现在 `server/storage/anythingllm.db` 这一个位置——如果某台开发机曾经跑过 `yarn dev:server`、`prisma migrate dev`，或任何没有走隔离环境的本地调试，这个文件会留在工作树里（它被 `.gitignore` 的 `*.db` 规则排除，不会提交，但也不会被任何脚本自动清理），之后同一台机器上的 `jest` 就会"顺带"连到这个已迁移的库而意外通过；干净 checkout、CI runner、容器 tmpfs 里没有这个文件，两个测试必然失败。

**已验证这个推断**：我自己的会话里确实在 `server/storage/` 下发现过一个 0 字节的 `anythingllm.db`（本轮工作早期某次未隔离的操作留下的，已清理）；更直接的证据是本次用的一次性容器（tmpfs 全新，`git ls-files -co --exclude-standard` 的 tar 管道天然不含被 gitignore 的 `*.db`）复现了两个失败，拿掉 fix 后行为完全一致，加上 fix 后两者都稳定通过——这组 RED/GREEN 对照本身就是对"缺一个已迁移的库"这个根因的直接验证，不需要另外搭一台"曾经跑过开发服务器"的机器来复现。

### 2.1 mcpServers.test.js

`DELETE /v1/mcp-servers/:name` 的处理函数调用 `MCPCompatibilityLayer.deleteServer()`（`utils/MCP/index.js:357`），它在真正从配置文件删除之前先删该 server 保存的员工凭证：

```js
const { UserMcpCredential } = require("../../models/userMcpCredential");
await UserMcpCredential.removeForServer(name);
```

`removeForServer` 是 `prisma.user_mcp_credentials.deleteMany(...)`（真实查询，这个测试文件没有 mock `models/userMcpCredential`）。表不存在时这个调用抛错，`deleteServer` 的 `catch` 把它变成 `{success:false, error:"Could not remove..."}` 并**不会**真的删除配置文件里的 server；"allows re-adding a deleted name"因此在第二步"重新添加同名 server"时撞上"已存在"的校验，得到 400 而不是期望的 200。同一个文件里"removes only the named server"这条也经同一条路径，干净环境下会一起失败（我在 RED 复现时两条都看到了失败，用户报告里点名的是前者，不影响这次修复的范围——修的是同一个根因）。

### 2.2 effectiveModel.test.js

`utils/chats/apiChatHandler.js` 顶层 `require` 链最终到 `utils/files/index.js`，其顶层代码在非 `development` 的 `NODE_ENV`（jest 默认设 `test`）下执行 `path.resolve(process.env.STORAGE_DIR, "documents")`；`STORAGE_DIR` 未设置时 `path.resolve(undefined, ...)` 直接抛 `TypeError`，整个套件加载失败。补上 `STORAGE_DIR` 之后，`ApiChatHandler.chatSync` 运行时会经 `utils/helpers/chat/sources.js` 的 `activeDocIdsForWorkspace` 真实查询 `prisma.workspace_documents`（这个测试文件没有 mock `utils/prisma` 或 `sources.js`），表不存在时整条调用链直接抛错。

## 3. 两种做法：选了 (a)

**(a) 临时 SQLite + 真实 `prisma migrate deploy`（已选）**。项目里已经有两处在用同一手法（`__tests__/utils/boot/instanceLease.test.js`、`__tests__/utils/prisma/sqliteBusyRetry.test.js`）：把 `prisma/` 整个拷到临时目录，改拷贝出来那份 `schema.prisma` 的 `url` 指向临时文件，用 `require.resolve("prisma/build/index.js")` 直接跑真实 CLI 的 `migrate deploy --schema <拷贝>`（绕开 `--url` 覆盖在这个 Prisma 版本上不可用的限制，不改 `schema.prisma`/CLI 调用方式本身），再用 `PrismaClient` 构造函数的 `datasources.db.url` 覆盖（这个覆盖在任何 Prisma 版本上都生效，和 schema 里写的是字面量还是 `env()` 无关）连到这个已迁移的临时库。`jest.mock("../../../utils/prisma", factory)` 的 factory 返回这个真实客户端（外加 `installSqliteBusyRetry`，与生产代码的包装方式一致）。

选它而不是 (b) 的理由：**真实 schema、真实迁移、真实约束都原样保留**，被替换的只是"数据存在哪个物理文件里"，不是查询行为本身——`removeForServer`/`activeDocIdsForWorkspace` 执行的还是一模一样的 SQL，真的会在表不存在、唯一约束冲突等情况下报错，这两个测试断言的"真的删除了凭证""真的能查到工作区文档"没有被弱化成"调用过某个 mock 函数"这种更弱的断言。这与 (b)"在 prisma 层打桩"的区别是：桩会要求我在两个测试里手写 `user_mcp_credentials`/`workspace_documents` 的假实现，等于重新发明一份跟真实 schema 可能脱节的行为（例如唯一约束、级联删除这类真实数据库才有的语义），而且维护成本随 schema 变化而增加；(a) 不需要手写任何假行为，schema 改了，迁移目录里天然就有新迁移，临时库自动跟上。

### 3.1 jest 的一个坑（踩过，记录下来避免复发）

`jest.mock(moduleName, factory)` 的 factory 不允许引用同一文件里"外层作用域的普通变量"——即使只是文件顶部的 `const fs = require("fs")`，babel 的 hoist 规则也会在 factory 里把它当成"未初始化的 mock 变量"直接报错（`mcpServers.test.js` 第一次没踩这个坑是因为我在 factory 内部另外 require 了一份；`effectiveModel.test.js` 第一次踩了，因为文件顶部已经有 `fs`/`os`/`path` 给 `STORAGE_DIR` 用，factory 里偷懒复用了同名变量）。两个文件现在都在 factory 内部各自重新 `require("fs")`/`require("os")`/`require("path")`，不依赖外层绑定。

## 4. 改动范围

只改了两个测试文件，+123/-0 行，没有改任何 `server/` 下的业务代码、没有碰 `prisma/schema.prisma`、没有改 `patches/`、没有 push、没有碰 `company_know_base`：

- `upstream/anything-llm/server/__tests__/endpoints/api/mcpServers.test.js`：新增 `jest.mock("../../../utils/prisma", ...)` 与 `afterAll` 清理。
- `upstream/anything-llm/server/__tests__/utils/chats/effectiveModel.test.js`：新增 `STORAGE_DIR` 临时目录、`jest.mock("../../../utils/prisma", ...)`、`afterAll` 清理。

## 5. 验证

### 5.1 环境

按 HANDOFF.md v3 §0.3 的更新协议，用 security 附录 A 的一次性容器法（复用共享 `ckb` profile 的 Docker 引擎，断网、降权到 uid 501、`node_modules` 只读复用共享命名卷 `ckb_upstream_nm_root`/`ckb_upstream_nm_server`、`/workspace` 是全新 tmpfs），没有新开 Colima VM。改写时把 `PATHS`/工作目录换成本 worktree，其余逻辑原样照搬。这个方法天然满足"干净环境、没有现成库"的前提：tmpfs 从空白开始，`git ls-files -co --exclude-standard` 的 tar 管道本来就不含被 `.gitignore` 排除的 `*.db` 文件。

### 5.2 RED（对基线内容，确认两个测试真的会失败、且失败原因对得上）

```
R_BASE=1 <runner> server/__tests__/endpoints/api/mcpServers.test.js server/__tests__/utils/chats/effectiveModel.test.js
```
退出码 `1`。`Test Suites: 2 failed, 2 total` / `Tests: 2 failed, 66 passed, 68 total`。失败详情：
- `mcpServers.test.js` › `DELETE /v1/mcp-servers/:name` › `allows re-adding a deleted name`：`Expected: 200, Received: 400`（`removes only the named server` 同样失败，见 2.1 节）。
- `effectiveModel.test.js`：`Test suite failed to run`（`event_logs`/相关表不存在）。

### 5.3 GREEN（工作区，含本次修复）

```
<runner> server/__tests__/endpoints/api/mcpServers.test.js server/__tests__/utils/chats/effectiveModel.test.js
```
退出码 `0`。`Test Suites: 2 passed, 2 total` / `Tests: 71 passed, 71 total`（`mcpServers.test.js` 68 项全过，含"allows re-adding a deleted name"与"removes only the named server"；`effectiveModel.test.js` 3 项全过）。

### 5.4 全量 server jest

```
R_WORKERS=2 R_MEM=4096m <runner>
```
退出码 `1`。`Test Suites: 1 failed, 148 passed, 149 total` / `Tests: 1 failed, 2886 passed, 2887 total`。唯一失败：`instanceLease.test.js` › `lets exactly one of several instances acquire the lease at the same time`——真实 SQLite 并发测试在容器 2 核限制下 5 秒超时，与本次改动无关（HANDOFF.md v3 §0.5 整合候选验证时已经点名过同一个测试、同一个环境根因："真实并发测试在容器里的 5 秒超时"，当时在纯净基线上同样复现过）。本次改动目标的两个文件均在全量结果中正常通过，没有出现在失败列表里。

### 5.5 ESLint

```
<runner> --exec sh -c 'cd server && node_modules/.bin/eslint __tests__/endpoints/api/mcpServers.test.js __tests__/utils/chats/effectiveModel.test.js'
```
退出码 `0`。两个文件各一条"File ignored because of a matching ignore pattern"提示（项目既有配置本就不对 `__tests__/` 跑这条 lint 规则，不是本次改动引入）。

## 6. 未验证项

- 真实 GitHub Actions 上的 unit/patches 作业重跑（本地一次性容器与 CI runner 环境高度相似但不是同一台机器）；判断为低风险，因为失败/通过的根因（是否存在已迁移的 SQLite 库）与具体 CI 环境细节无关，只取决于"这个文件存不存在"，而一次性容器的 tmpfs 与典型 CI 的全新 checkout 在这一点上是等价的。
- `instanceLease.test.js` 的 5 秒超时失败没有在"更宽松资源"的环境下单独复核排除（例如只跑这一个文件、给更多 CPU）；HANDOFF.md v3 §0.5 已经做过这个排除（用 `git archive 63b1f80` 在同一个容器环境里跑出同样的超时），本次没有重复这个动作。
- 没有验证"开发机残留已迁移库导致测试意外通过"这个历史成因在其他机器上的真实发生路径（例如具体是谁、什么时候跑过 `yarn dev:server`）；根因层面的技术判断（字面量 url、无运行时覆盖、`.gitignore` 排除 `*.db`）已经通过阅读源码与一次性容器实测确认，不依赖这个历史细节也成立。

## 7. 提交与分支

`fix/baseline-test-failures`（基于 `687cc16`），提交 `9363112f7ad0b30fe33ccae8654fb2d9171ca9e3`，未 push、未合并、未碰 `company_know_base`。
