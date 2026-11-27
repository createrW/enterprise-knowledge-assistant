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
| 镜像 `ckb/anythingllm:local` | `sha256:95b7c44f592f2089a5117e0799e8f2acb74b70c5b6ca7776c19dcf0b8b1c35e8` |
| 镜像 `ckb/mock-llm:local`（端点 A、B 共用） | `sha256:877e0fc7e09412f6db6259bc7e37f8f82124e584f71d96b50fd548bcfd383d9f` |
| 镜像 `ckb/mock-mcp:local` | `sha256:c8df2fe0f8ab892bc9008321d67564f2c75ec566ec98617fc81c9811eb25398b` |
| 镜像 `ckb/devbox:node24` | `sha256:4c3f868cf17db25fad6d5f5c894b37e65ed9f79d9a59c311b99a855cb69b60e0` |

镜像均在本地由 `env/bin/app-up` 按当前源码构建；上表是本地镜像 ID，不是镜像仓库的 digest。

## 执行的命令与结果

最近一次完整验证在代码审查修复之后执行（2026-11-27，运行 id `mvp-final-20261127091124`）：15 项检查依次运行，退出码全部为 0；检查前后文件树的内容摘要一致（2383 个文件），即所有检查针对的是同一份代码。

| 命令 | 结果 |
|---|---|
| `env/bin/e2e`（app-reset：清空数据、按当前源码重建镜像、启动、播种，然后运行全部 e2e） | 112/112 通过；测试部分用时约 236 秒，加上重建共约 7 分钟 |
| `tests/e2e/restart-recovery.sh` | 通过：嵌入进行中重启容器，任务在重启后完成，chunk 数为 3，与对照一致且没有重复 |
| jest（上游与新增的全部单元测试，应用栈运行期间以 `--maxWorkers=2` 执行） | 2883 项通过、5 项跳过（共 2888 项；124 个 suite，跳过的 1 个是上游自带的 ffmpeg suite，与基线一致），0 失败 |
| `scripts/verify-patches.sh patches/all.patch`（在纯净上游副本上应用全量补丁，再运行全部 jest） | 2883 项通过、5 项跳过，与工作树的结果一致 |
| `yarn lint:ci`、`yarn translations:verify`、前端 `vite build` | 通过 |
| 重新生成 swagger | `openapi.json` 与路由注释一致（生成前后哈希相同） |
| mock-llm、mock-mcp 的单元测试 | 通过 |
| `env/bin/verify-isolation` | 通过 |
| 容器日志检查 | anythingllm、mock-mcp、mock-llm-a/b 的日志中都没有 JWT 样式的字符串，也没有 MCP 凭证原文 |
| 文档路径检查（README、启动、演示、架构、威胁模型、一致性策略、测试、贡献与本报告） | 没有失效的引用。脚本未能自动解析的引用逐一人工核实：除 1 处是容器内的运行时目录 `storage/originals/` 外，其余都是省略了目录的文件名，文件均存在 |

U16 时还执行过以下检查，本次没有重复：
- 在全新环境上连续执行两次 `env/bin/e2e`，各 112/112 通过。重置后旧的演示 key 失效，播种会自动重新签发。
- 在已播种的环境上再执行一次 `env/bin/seed`，结果是幂等的：文档"已存在"，演示 key"仍然有效"，没有产生重复数据。
- 第一次在应用栈运行期间执行 jest 时，一个 worker 被 SIGKILL 终止。VM 约 4.8 GiB 内存且没有 swap，推测是内存不足。此后 jest 一律以 `--maxWorkers=2` 运行。

e2e 的 112 项包括：原有 13 个文件的 80 项，以及 `90-acceptance-matrix` 的 32 项（5 个 AE、27 行矩阵）。
最终验证的脱敏日志保存在本地 `.spec-first/workflows/spec-work/workspace/mvp-final-20261127091124/logs/`；U16 的运行日志在 `.research/_work/u16-e2e-run1.log`、`u16-e2e-run2.log`。两者都不入库。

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
