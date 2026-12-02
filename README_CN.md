<h1 align="center">企业内部多模型知识助手</h1>

<p align="center">
  部门之间互不可见的企业知识问答：<br/>
  <b>权限在检索之前生效</b> · <b>引用能定位到原文</b> · <b>工具以员工本人的身份执行</b>
</p>

[English](README.md) · 简体中文

<div align="center">

[安装](#安装) · [演示路线][demo] · [架构说明][architecture] · [威胁模型][threat-model] · [验收报告][acceptance]

[![CI][badge-ci]][ci-workflow]&nbsp;[![版本 v0.3.0][badge-version]](CHANGELOG.md)&nbsp;[![底座 AnythingLLM @ b0144700][badge-base]][upstream-commit]&nbsp;[![运行时 Node.js 24][badge-node]][devbox-dockerfile]&nbsp;[![数据库 SQLite · Prisma][badge-db]][prisma-schema]&nbsp;[![向量库 LanceDB][badge-vector]][arch-topology]&nbsp;[![工具协议 MCP][badge-mcp]][arch-mcp]

</div>

### 分角色实操演示（MP4 播放器 · GitHub 网页内联预览）

> 本地打开 [`docs/validation/ui/en/demo-player.html`](docs/validation/ui/en/demo-player.html) 可使用多标签交互式 MP4 播放器（支持播放/暂停、进度条拖拽与 `0.75×` / `1.0×` / `1.25×` 倍速切换）；在 GitHub 网页端可直接内联观看下方实操动图（点击任意画面即可跳转对应的 `.mp4` 高清视频）。

**1. 研发工程师视角（`alice`）— 四模型单按钮下拉（`deepseek-v4.1.flash` + Claude 4.5/4.6）与 `skills/xxxx` 自动胶囊**

<video src="docs/validation/ui/en/demo-user-rd.mp4" poster="docs/validation/ui/en/en-sources-pages.png" controls playsinline preload="metadata" width="100%">
  <a href="docs/validation/ui/en/demo-user-rd.mp4"><img src="docs/validation/ui/en/demo-user-rd.gif" alt="角色 1 实操演示 — 研发工程师（alice）" width="100%" /></a>
</video>

<details>
<summary><b>2. 财务专员视角（<code>bob</code>）— 自部署 <code>deepseek-v4.1.flash</code>、<code>claude-haiku-4-5</code> 与检索前跨部门隔离</b></summary>
<br/>
<video src="docs/validation/ui/en/demo-role-finance.mp4" poster="docs/validation/ui/en/en-cross-dept.png" controls playsinline preload="metadata" width="100%">
  <a href="docs/validation/ui/en/demo-role-finance.mp4"><img src="docs/validation/ui/en/demo-role-finance.gif" alt="角色 2 实操演示 — 财务专员（bob）与跨部门隔离" width="100%" /></a>
</video>
</details>

<details>
<summary><b>3. 平台管理员视角（<code>admin</code>）— TTFT p50 / p95 / p99 延迟监控与模型白名单治理</b></summary>
<br/>
<video src="docs/validation/ui/en/demo-admin-ops.mp4" poster="docs/validation/ui/en/en-model-stats.png" controls playsinline preload="metadata" width="100%">
  <a href="docs/validation/ui/en/demo-admin-ops.mp4"><img src="docs/validation/ui/en/demo-admin-ops.gif" alt="角色 3 实操演示 — 平台管理员（admin）监控与治理" width="100%" /></a>
</video>
</details>

这是一个面向企业内部的知识问答系统，在开源项目 [AnythingLLM][upstream] 的固定版本上二次开发而成。每个部门有自己的知识库和可选的模型，员工通过网页、官方命令行或 API 提问，回答附带能定位到原文的引用，模型还可以用员工本人的权限调用内部工具。

它针对的是企业把内部文档交给大模型之前必须先回答的三个问题：谁能看到什么，回答的依据在哪里，模型替谁做了什么。三者各有对应的实现和自动化测试。

> [!NOTE]
> 自动化测试与并发压测使用仓库自带的确定性 mock 模型（支持可控 TTFT 与分块流式延迟），保证所有断言离线可复现；独立的 `live` 栈可直接接入 Claude 官方 Anthropic API 与自部署 OpenAI 兼容端点。项目验证权限边界、状态一致性、协议行为与流式尾延迟，不对开放域回答做主观打分；系统架构边界见[已知限制](#已知限制)。

| 一览 | 说明 |
|---|---|
| 改动规模 | 相对上游 291 个文件，新增 43,335 行、删除 1,741 行，9 个数据库迁移 |
| 测试 | jest 3,406 项通过（5 项跳过，与上游基线相同）；`node:test` 两阶段端到端 152 项（148 + 4）通过；Playwright 真浏览器 E2E 7 项通过 |
| 并发与延迟 | `load` / `stress` 开环 SSE 压测最大可持续吞吐 5 RPS（10 RPS 触及拐点），跨部门泄漏 0；k6 10 RPS 混合接口 p95 = `446.50 ms`（0% 错误） |
| 验证 | 27 行权限回归矩阵，19 项威胁逐项对应测试，记录见[验收报告][acceptance] |
| 模型 | 支持 Claude 官方 API（`claude-sonnet-4-6` / `claude-opus-4-6`）与自部署 OpenAI 兼容端点，提供 `/settings/model-stats` TTFT 监控 |
| 运行环境 | `dev`（13001）/ `test`（13003）/ `live`（13005）三栈完全隔离：本地默认用专属 Colima 虚拟机，CI 与 Linux 上用原生 docker |

## 目录

- **了解项目**：[要解决的问题](#要解决的问题) · [能力与证据](#能力与证据) · [系统总览](#系统总览) · [界面](#界面)
- **上手使用**：[安装](#安装)（[依赖](#依赖) · [步骤](#步骤) · [配置](#配置)）· [用法](#用法)（[网页](#网页) · [命令行](#命令行) · [开发者 API](#开发者-api)）
- **设计与验证**：[关键设计](#关键设计) · [验证](#验证) · [已知限制](#已知限制)
- **项目信息**：[与上游的关系](#与上游的关系) · [仓库结构](#仓库结构) · [文档](#文档) · [工程方法](#工程方法) · [参与贡献](#参与贡献) · [许可](#许可)

## 要解决的问题

把内部文档交给大模型做检索增强问答（RAG），跑通演示并不难，难的是在企业内部上线之前必须成立的几件事：

- 研发部的员工不能问出财务部的文档，并且这条限制在网页、API 和命令行里必须一致。
- 文档会更新、会删除，旧内容不能继续出现在回答和引用里。
- 回答要能追到原文的具体位置，而不是只给一个文件名。
- 模型替员工调用内部系统时，用的必须是员工本人的权限；写操作要本人确认，事后可以查到。

这个项目先在候选的开源底座里做了选型（[ADR-0001](docs/architecture/adr-0001-base-selection.md)），再在未修改的上游上[复现问题](docs/validation/reproduction.md)，然后把缺的部分补上，每一条都用自动化测试固定下来。

复现阶段确认了一个真实缺口：上游的开发者 API key 不绑定用户，任何一个 key 都能跨部门读取（对应上游 issue [#6661](https://github.com/Mintplex-Labs/anything-llm/issues/6661)）。这个缺口的修复被做成了可以单独提交给上游的补丁，见[与上游的关系](#与上游的关系)。

## 能力与证据

证据一列里，“端到端”后面的编号是 `tests/e2e` 下测试文件的前缀，点开就是对应的测试文件；“矩阵”后面的数字是[权限回归矩阵][matrix]的行号，每一行对应 [`90`][e2e-90] 里一个以“矩阵 NN”开头的测试。

| 能力与做法 | 证据 |
|---|---|
| **部门隔离**<br/>部门就是工作区，也是向量库的 namespace。成员校验在向量查询之前完成，非成员得到 404，其他部门的内容不会进入模型上下文 | 端到端 [`00`][e2e-00]、[`20`][e2e-20]，[矩阵][matrix] 01–03。mock 模型记录它收到的 prompt，测试直接断言其中没有其他部门的内容 |
| **网页、API 与 CLI 权限一致**<br/>API key 绑定用户，只存哈希；`/v1` 的每条路由都声明访问级别，默认拒绝；官方 CLI 不做修改 | 路由清单测试 [`routeAccessInventory`][route-inventory]；端到端 [`12`][e2e-12]、[`20`][e2e-20]、[`21`][e2e-21] |
| **可靠的索引**<br/>持久化任务表加进程内 worker。失败自动重试并退避，也可以手动重试；服务重启后继续执行 | 端到端 [`30`][e2e-30]；重启恢复脚本 [`restart-recovery.sh`][restart-recovery] |
| **更新与删除的一致性**<br/>先改记录，后清向量；读取侧只认活动文档；历史引用变为“已删除” | 端到端 [`31`][e2e-31]，[矩阵][matrix] 16–18 |
| **可以定位的引用**<br/>保留原件，记录页码与字符偏移；查看器高亮被引用的片段；原件按权限下载 | 端到端 [`32`][e2e-32]、[`40`][e2e-40] |
| **模型白名单与统计监控**<br/>支持 Claude 官方 Anthropic API 与自部署 OpenAI 兼容端点；管理员为每个部门配置允许模型，前端展示自定义提供方标签与 `/settings/model-stats` TTFT 监控页 | 端到端 [`50`][e2e-50]、[`51`][e2e-51]；Jest [`modelStats`](upstream/anything-llm/server/__tests__/utils/observability/modelStats.test.js) |
| **以员工身份执行工具**<br/>MCP 工具按部门授权，调用时注入员工本人的凭证；写操作须本人在网页中确认，API 与 CLI 一律拒绝；每次调用都有脱敏的审计记录 | 端到端 [`60`][e2e-60]、[`61`][e2e-61]，[矩阵][matrix] 21–24 |
| **三栈隔离与真实模型接入**<br/>`dev`/`test`/`live` 隔离容器、卷、密钥与端口（13001/13003/13005），破坏性测试脚本禁止操作 `live` 栈 | [环境隔离手册](docs/operations/environments.md)；`env/bin/verify-isolation` |
| **真浏览器全链路与并发压测**<br/>Playwright 容器覆盖登录隔离、引用高亮、模型切换、MCP 审批、上传索引与统计页；开环 SSE + k6 测得 p50/p95/p99 与 0 泄漏 | [`tests/browser/`](tests/browser/)；[`perf/`](perf/) 与 [load 报告](perf/reports/20261201T185315Z-load/report.md) |

## 系统总览

```mermaid
flowchart TB
  subgraph clients["入口"]
    web["网页<br/>登录会话（JWT）"]
    cli["官方 CLI 与开发者 API<br/>绑定用户的 API key"]
  end

  subgraph app["AnythingLLM（固定版本 + 本项目的改动）"]
    authn["身份解析<br/>两个入口得到同一个用户"]
    authz["访问控制<br/>成员校验 · /v1 访问分级"]
    chat["检索与对话<br/>先校验，再查向量库"]
    idx["索引任务 worker<br/>持久化 · 重试 · 重启恢复"]
    tools["工具调用<br/>部门授权 · 本人凭证 · 写操作确认"]
  end

  subgraph data["数据"]
    sql[("SQLite<br/>用户 · 工作区 · 任务 · 凭证 · 审计")]
    vec[("LanceDB<br/>每个部门一个 namespace")]
    files[("原件与解析结果")]
  end

  subgraph ext["外部端点（演示环境中是 mock）"]
    ma["模型端点 A"]
    mb["模型端点 B"]
    mcp["工单系统（MCP）"]
  end

  web --> authn
  cli --> authn
  authn --> authz
  authz --> chat
  authz -->|"入队"| idx
  authz --> sql
  chat --> vec
  chat -->|"白名单内的模型"| ma
  chat --> mb
  chat --> tools
  tools -->|"调用者本人的凭证"| mcp
  tools -->|"审计记录"| sql
  idx --> vec
  idx --> files
```

核心思路只有一句：**部门就是工作区**。检索、模型上下文、引用、原件、模型选择和工具授权，都以“当前用户是不是该工作区的成员”为前提。网页会话和绑定用户的 API key 解析出同一个用户，所以各个入口的权限一致。完整说明见[架构文档](docs/architecture/architecture.md)。

## 界面

| 带页码的引用 | 定位原文 |
|:---:|:---:|
| ![回答与带页码的来源侧栏][shot-sources] | ![原文查看器高亮被引用的片段][shot-viewer] |
| 来源按文档合并，标出被引用的页码 | 查看器打开被引用的那一页并高亮片段，原件可以下载 |

| 索引进度 | 写操作确认 |
|:---:|:---:|
| ![文档管理器显示索引进度与重试次数][shot-indexing] | ![写操作的确认卡][shot-approval] |
| 上传新版本后显示重试次数；新版本生效之前，当前版本继续可用 | 确认卡完整展示将要发送的参数，没有“始终允许”，超时自动放弃 |

| 调用记录 | 跨部门提问 |
|:---:|:---:|
| ![工具调用记录][shot-logs] | ![财务部员工询问研发部的内容][shot-cross-dept] |
| 员工只能看到本人的调用，参数与结果都经过脱敏 | 财务部的 bob 问研发部的口令，进入模型上下文的只有财务部的文档 |

截图里的回答来自 mock 模型。它把收到的问题和上下文中的“暗号”原样回显：每份演示文档都有唯一的暗号，所以测试可以直接断言哪些文档进入了模型上下文，不依赖模型碰巧没有提到什么。全部 64 张截图和采集方式见[界面运行验证](docs/validation/ui/README.md)，演示路线见 [docs/demo.md](docs/demo.md)。

## 安装

### 依赖

| 依赖 | 要求 | 说明 |
|---|---|---|
| 操作系统 | macOS 或 Linux | macOS 已在 Apple Silicon 上验证；Linux 用 `CKB_RUNTIME=docker` 走原生 docker |
| [Colima][colima] | 0.10 或更高 | 提供专属虚拟机，验证版本 0.10.3 |
| Docker CLI | 带 compose 插件 | 验证版本：Engine 29.5、Compose 5.6 |
| 资源 | 4 vCPU、5 GiB 内存 | 虚拟机的默认配置；首次构建建议预留 20 GB 磁盘 |

主机上不需要安装 Node 或任何项目依赖，它们都在虚拟机里的容器内。脚本只在自身进程内使用 Docker context `colima-ckb`，不会改动主机上已有的其他 Colima profile 或 Docker context。

### 步骤

```bash
git clone https://github.com/createrW/enterprise-knowledge-assistant.git
cd enterprise-knowledge-assistant

env/bin/vm-up      # 创建并启动专属虚拟机（profile ckb），首次约 1–2 分钟
env/bin/app-up     # 生成本地密钥，构建并启动应用栈，首次约 5 分钟
env/bin/seed       # 播种演示数据：两个部门、三个账号、演示文档
cli/build.sh       # 构建官方 CLI
```

用下面的命令确认应用已经就绪：

```bash
curl -s http://127.0.0.1:13001/api/ping
```

返回 `{"online":true}` 之后，就可以打开 <http://127.0.0.1:13001> 登录。更多细节与常见问题见[启动说明][startup]。

### 配置

配置集中在三个本地文件里。它们由脚本生成，已被 git 忽略，不要提交：

| 文件 | 内容与生成方式 |
|---|---|
| `env/app.env` | 应用密钥 `JWT_SECRET`、`SIG_KEY`、`SIG_SALT`，以及模型端点的配置。`env/bin/app-up` 首次运行时按模板 `env/app.env.example` 生成 |
| `env/ckb.env` | 演示账号的密码、mock 服务的测试令牌、演示用的工具凭证。与 `env/app.env` 同时生成 |
| `env/demo-keys.env` | alice 与 bob 的演示 API key。由 `env/bin/seed` 写入，重置环境后重新签发 |

两个模型端点都只靠环境变量接入：端点 A 使用 `GENERIC_OPEN_AI_*`，端点 B 使用 `LITE_LLM_*`，默认都指向仓库自带的 mock 模型。接入真实模型的做法与边界见[两个模型端点](#两个模型端点)。

## 用法

### 网页

打开 <http://127.0.0.1:13001> 登录。界面语言可以在“账户设置 › 语言偏好”里切换为中文。

| 账号 | 角色 | 密码 |
|---|---|---|
| `admin` | 管理员，可以访问所有部门 | `env/ckb.env` 中的 `CKB_ADMIN_PASSWORD` |
| `alice` | 研发部员工 | `env/ckb.env` 中的 `CKB_ALICE_PASSWORD` |
| `bob` | 财务部员工 | `env/ckb.env` 中的 `CKB_BOB_PASSWORD` |

[演示路线][demo]按角色把主要场景走一遍：管理员上传新版本并观察索引进度，alice 选择模型提问、定位原文并下载原件，确认一次写操作并查看调用记录，最后是 bob 的越权尝试。各步骤的效果见上面的[界面](#界面)。

### 命令行

命令行用的是未经修改的官方 CLI，身份完全由 API key 决定。演示 key 在 `env/demo-keys.env` 里，员工也可以在网页的账户设置中自助创建自己的 key。

```bash
set -a; source env/demo-keys.env; set +a
ANYTHING_LLM_API_KEY="$CKB_DEMO_KEY_ALICE" \
  cli/any prompt -w rd "查一下值班交接口令" < /dev/null
```

```text
【mock:alpha/ckb-alpha】收到问题：查一下值班交接口令。上下文标记：RD-7731, RD-7733, RDV1-1001
```

mock 模型把收到的问题和上下文里的暗号原样回显，输出里的“上下文标记”就是这些暗号。这三个都来自研发部的文档，说明进入模型上下文的只有研发部的内容。换成财务部的工作区，alice 不是成员，服务端返回 404，CLI 报错 `Stream request failed with status 404` 并以退出码 1 结束：

```bash
ANYTHING_LLM_API_KEY="$CKB_DEMO_KEY_ALICE" \
  cli/any prompt -w finance "查一下差旅报销审批编号" < /dev/null
```

<details>
<summary>命令行的参数与环境变量</summary>

- `-w <slug>`：选择工作区，也就是部门。员工使用时应当始终指定
- `-t`、`--nt`：选择已有的对话线程，或者新建一个
- `-S`：关闭流式输出
- `-a`：附加图片
- `ANYTHING_LLM_API_KEY`：调用者本人的 API key
- `ANYTHING_LLM_DEFAULT_WORKSPACE_SLUG`：省略 `-w` 时使用的工作区

</details>

在脚本里调用、又不需要管道输入时，加上 `< /dev/null`，否则 CLI 会一直等待标准输入。完整说明见 [cli/README.md](cli/README.md)。

### 开发者 API

同一个 key 可以直接调用 `/api/v1`，权限与网页、命令行一致：

```bash
set -a; source env/demo-keys.env; set +a
for ws in rd finance; do
  curl -s -o /dev/null -w "$ws %{http_code}\n" \
    -H "Authorization: Bearer $CKB_DEMO_KEY_ALICE" \
    "http://127.0.0.1:13001/api/v1/workspace/$ws"
done
```

```text
rd 200
finance 404
```

alice 是研发部的成员，不是财务部的成员，所以第二个请求得到 404，原因见[权限在检索之前生效](#权限在检索之前生效)。全部接口见运行中的 Swagger 文档 <http://127.0.0.1:13001/api/docs>。

工具调用记录也可以经 `GET /api/v1/tool-call-logs` 读取：员工的 key 只能读到本人的记录，管理员的 key 读到全部，并可以按用户和状态筛选。

<details>
<summary>常用命令：启动、停止、重置、测试</summary>

| 命令 | 作用 |
|---|---|
| `env/bin/app-up [--no-build]` | 构建并启动应用栈；`--no-build` 跳过构建，直接启动 |
| `env/bin/app-down` | 停止应用容器，保留数据 |
| `env/bin/app-reset` | 清空应用数据（数据库、向量库、上传文件），重新启动并播种 |
| `env/bin/seed` | 播种演示数据；重复执行是安全的，只补齐缺失的部分 |
| `env/bin/e2e [--no-reset] [测试文件]` | 运行端到端测试；默认先重置并播种，`--no-reset` 直接在当前环境上运行 |
| `env/bin/dx <命令>` | 在开发容器中执行命令，例如 `env/bin/dx node -v` |
| `env/bin/verify-isolation` | 检查隔离边界与端口策略 |
| `env/bin/down [--purge]` | 停止整个 compose 项目；`--purge` 同时删除数据卷 |
| `env/bin/vm-down [--delete]` | 停止虚拟机；`--delete` 彻底删除 |

</details>

## 关键设计

### 权限在检索之前生效

```mermaid
sequenceDiagram
  autonumber
  participant U as 员工（网页或 CLI）
  participant S as 服务端
  participant V as 向量库
  participant L as 模型端点
  U->>S: 在某个部门的工作区里提问
  S->>S: 解析身份（JWT 或绑定用户的 key）
  alt 不是该部门的成员
    S-->>U: 404，与“工作区不存在”无法区分
    Note over S,L: 向量库和模型都没有被访问
  else 是成员
    S->>V: 只在该部门的 namespace 内检索
    V-->>S: 候选片段
    S->>S: 只保留活动文档的片段
    S->>L: 问题与片段（模型必须在白名单内）
    L-->>S: 流式回答
    S-->>U: 回答与引用（文档、页码、偏移）
  end
```

- 过滤发生在向量查询之前，不是先检索再按权限筛结果，所以其他部门的片段从一开始就不在候选集里。
- `/v1` 的每条路由都声明一个访问级别：已认证、成员、本人、管理员。新增路由如果没有声明，路由清单测试会失败。
- 非成员和“不存在”返回同样的 404，接口不泄露某个部门或文档是否存在。

### 索引是持久化的任务

```mermaid
stateDiagram-v2
  direction LR
  [*] --> queued: 入队
  queued --> processing: 领取
  processing --> succeeded: 成功
  processing --> queued: 重试或重启恢复
  processing --> failed: 不可重试或重试耗尽
  failed --> queued: 手动重试
  queued --> cancelled: 文档被移除
  processing --> cancelled: 文档被移除
  succeeded --> [*]
```

- 嵌入、替换和清理都经过任务表，接口立即返回任务，界面实时显示进度；刷新页面或重启服务后，状态仍然在。
- 每次尝试开始之前，先清掉上一次尝试可能写入的片段，所以重试和重启都不会留下重复或孤儿数据。
- 替换文档时，新版本索引完成之前旧版本继续生效；新版本失败，旧版本不受影响。

### 更新与删除的一致性

哪些文档“活着”只看数据库里的记录。删除和替换都是先改记录、后清向量，读取侧一律按活动文档过滤。请求一完成，检索、模型上下文和引用就反映新状态；向量与缓存的物理清理由后台任务完成，最终一致。历史对话里指向已删除文档的引用显示为“已删除”，不再带正文。完整的时序和边界见[一致性策略](docs/architecture/consistency-policy.md)。

### 工具以员工本人的身份执行

```mermaid
flowchart TD
  call(["模型决定调用工具"]) --> auth{{"部门已授权这个服务？调用者仍是成员？"}}
  auth -->|"否"| denied["拒绝"]
  auth -->|"是"| cred{{"调用者配置了本人的凭证？"}}
  cred -->|"否"| missing["不发出请求"]
  cred -->|"是"| ro{{"是只读工具？"}}
  ro -->|"是"| exec["带调用者本人的凭证调用"]
  ro -->|"否，来自 CLI 或开发者 API"| need["拒绝：写操作只能在网页中确认"]
  ro -->|"否，来自网页"| confirm{{"本人在确认卡上批准？"}}
  confirm -->|"拒绝，或 120 秒内没有操作"| rejected["不执行"]
  confirm -->|"批准"| exec
  denied --> audit[("审计记录：参数与结果预览已脱敏")]
  missing --> audit
  need --> audit
  rejected --> audit
  exec --> audit
```

- 凭证按用户加密存储，只写不回显；管理员只能看到“是否已配置”，读不到内容。
- 工具是否只读，以服务端的配置为准，不信任 MCP 服务自己的声明。
- 每一次调用都重新校验授权与成员关系：会话中途被撤销授权，下一次调用就会被拒绝。
- 所有结果都进入审计记录，包括被拒绝和超时的调用。员工只能看本人的记录，管理员看全部。

### 两个模型端点

多类模型提供方均通过三栈环境变量（`dev`、`test`、`live`）配置接入：`live` 栈支持同时连接 Claude 官方 API（`anthropic`：`claude-sonnet-4-6` / `claude-opus-4-6`）与自部署 OpenAI 兼容端点（`generic-openai`），`dev` 与 `test` 栈默认连接确定性 mock 端点。管理员按部门配置可选模型白名单；员工的模型选择仅作用于当前会话，服务端对每次请求强制校验白名单（越权返回 403），并在 `/settings/model-stats` 实时汇总各模型的 TTFT 与端到端延迟分位数。完整配置步骤见[环境隔离与接入](docs/operations/environments.md)。

## 验证

下面的结果来自本地运行；GitHub Actions 现在会在每次推送与 Pull Request 上自动运行 lint、单元测试、补丁检查与端到端测试（见上方徽章，详情见[测试口径的 CI 一节](docs/testing.md#ci)）。表后的三条命令可以复现其中自动化的部分。

| 层 | 工具 | 规模 | 证明什么 |
|---|---|---|---|
| 单元与集成 | jest | 3,406 项通过（167 个 suite 通过、1 个跳过），5 项跳过（与上游基线相同） | 中间件、模型层、切分与偏移、一致性、访问判定、模型统计与超时、工具授权与审计的逻辑 |
| 端到端 | `node:test`，零依赖 | 152 项通过（148 项含 Anthropic 提供方 + 4 项 `abc-v1` 语料隔离），另有重启恢复、租约冲突与备份恢复脚本 | 真实的 HTTP、SSE、WebSocket 与官方 CLI 行为及多部门语料隔离 |
| 权限回归矩阵 | 端到端测试 `90` | 27 行，加 5 个验收场景 | 每个入口、每种越权尝试的预期结果 |
| 真浏览器 E2E 与界面验证 | Playwright Chromium + 截图 | 7 项通过；累计 70 张截图（含 6 张 `v3-*.png`） | 登录隔离、流式引用高亮、模型切换、确认卡、上传索引与 `/settings/model-stats` 展示 |
| 并发与 SSE 压测 | `perf/sse-bench.mjs` + `grafana/k6` | `load`（1–20 RPS + k6 10 RPS）与 `stress`（拐点 10 RPS + k6 20 RPS） | 开环 SSE 流式 TTFT/E2E 分位数、0 泄漏、限流 429 与 SQLite busy retry 观测 |
| 补丁验证 | `scripts/verify-patches.sh` | 两个补丁 | 导出的补丁能应用到纯净的上游副本，并且测试通过 |

### 性能基线与并发压测

压测在 `test` 栈隔离容器内执行（宿主机分配给 Colima VM 的资源上限：4 vCPU、5,142,581,248 B 内存），mock LLM 配置受控流式延迟模型（TTFT 300±50 ms、20 chunk × 20 ms 间隔）。详细数据见 [load 报告](perf/reports/20261201T185315Z-load/report.md) 与 [stress 报告](perf/reports/20261201T184939Z-stress/report.md)：

| 测试项目 | 负载规模 | 成功 / 错误 | 校正后 TTFT（p50 / p95 / p99） | 端到端 / 补充观测 |
|---|---|---|---|---|
| 零延迟基线（SSE） | 5 RPS（50 请求） | 50 / 50（0%） | `105.48 / 206.72 / 252.34 ms` | E2E p99 = `266.3 ms`，跨部门泄漏 **0** |
| Load 阶梯（SSE） | 1 RPS（60 请求） | 60 / 60（0%） | `426.34 / 506.57 / 554.13 ms` | — |
| Load 阶梯（SSE） | 2 RPS（120 请求） | 120 / 120（0%） | `434.14 / 511.27 / 720.69 ms` | — |
| Load 阶梯（SSE，可持续峰值） | 5 RPS（300 请求） | 300 / 300（0%） | `434.34 / 731.01 / 833.94 ms` | E2E p95 = `1108.9 ms`，p99 = `1232.35 ms` |
| Load 阶梯（SSE） | 10 RPS（600 请求） | 600 / 600（0%） | `479.52 / 4867.18 / 6257.08 ms` | 超出 p99 ≤ 5000 ms SLA；20 RPS 丢弃 558/1200（46.50% err） |
| Stress 探测（SSE） | 10 RPS（300 请求拐点） | 271 / 300，29 dropped（9.67% err） | `2712.51 / 8888.35 / 9386.06 ms` | 最大可持续吞吐 **5 RPS**，泄漏 **0** |
| k6 混合接口（10 RPS，30s） | 300 请求（get/search/chat） | 300 / 300（0% err，0 dropped） | — | `p50=13.09 ms`，`p95=446.50 ms`（`chat_query p95=525.20 ms`）；`ckb_db_busy_retries_total` 增量 0 |
| 限流 429 突发探测 | 单源连续请求 35 次 | 5 / 35 返回 HTTP 429 | — | 首次 429 响应头带 `Retry-After: 300` |

```bash
# 端到端（test 栈：重置环境、播种并运行两阶段端到端测试）
CKB_STACK=test env/bin/e2e
# 真浏览器 E2E（test 栈）
CKB_STACK=test env/bin/browser-e2e
# 开环 SSE + k6 smoke 压测（test 栈）
CKB_STACK=test env/bin/perf --profile smoke
# 单元与集成测试
CKB_STACK=test env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest --maxWorkers=2'
# 补丁验证：冻结补丁 0001 的哈希、all.patch 与源码树一致、在纯净上游上应用 all.patch 并运行 jest
CKB_STACK=test scripts/verify-patches.sh
# shell 脚本检查
scripts/lint-shell.sh
```

- [威胁模型](docs/architecture/threat-model.md)列出 19 项威胁，每一项都写明缓解措施和对应的测试，并单独列出没有处理的残余风险。
- 这里验证的是工程行为：系统把正确的内容交给了模型，拦住了不该交出去的内容，并如实记录了发生的事情。模型回答得好不好不在验证范围内，评测方法的建议见[测试口径](docs/testing.md)。
- 最近一次完整验证的 16 项检查、运行环境与结果见[验收报告](docs/validation/acceptance-report.md)。

## 已知限制

当前系统设计包含以下架构边界与工程取舍：

- **CI 不对开放域回答质量做主观评分。** 自动化回归与压测全程使用确定性 mock 模型，用以严格断言权限隔离、一致性、协议行为与延迟分位数；接入真实模型后的效果评测方法见[测试口径](docs/testing.md)。
- **权限的粒度是部门。** 同一部门内没有文档级权限；管理员可以访问所有部门，上游的 manager 角色也不受部门隔离约束，不应分配给员工。
- **API key 没有自动过期与轮换。** 泄露后需由本人或管理员手动吊销。
- **单节点写租约架构。** SQLite 与进程内索引 worker 通过实例租约锁保证单写者一致性，未做多副本水平扩展。
- **TLS 终结由外部网关承担。** 容器各栈默认仅绑定本机回环地址（`127.0.0.1`），公网暴露时需前置反向代理或安全隧道；应用层限流与跨域收紧已内置，见 `upstream/anything-llm/server/utils/security/rateLimits.js` 与 `tests/e2e/16-rate-limit-cors-audit.test.mjs`。
- **深层管理后台以桌面视口为主**，核心对话页与工作区模型选择器已支持响应式布局。
- **运行脚本支持 macOS（Colima）与 Linux（`CKB_RUNTIME=docker`）**；Windows 未验证。

完整的残余风险见[威胁模型](docs/architecture/threat-model.md#残余风险与范围之外)，后续工作见[贡献记录](docs/contributions.md#后续工作)。

## 与上游的关系

- 上游源码原样导入 `upstream/anything-llm/` 后原地修改。基线提交保留为标签 `upstream-baseline-b0144700`，其中 `upstream/anything-llm/` 的内容与上游在该 commit 的文件逐条一致。
- `patches/0001-user-scoped-api-keys.patch` 是“API key 绑定用户”这一项的独立补丁，可以直接应用到上游的固定 commit 并通过全部测试，[PR 说明](docs/contributions/upstream-pr-user-scoped-api-keys.md)也已经写好。它还没有提交给上游。
- `patches/all.patch` 是相对上游的全部改动，与“基线标签到当前版本”的差异逐字节一致，用来在任何时候复现本仓库的上游树。
- 哪些能力直接复用了上游、每个实施单元改了什么、相对上游的行为变化，见[贡献记录](docs/contributions.md)。

## 仓库结构

| 路径 | 内容 |
|---|---|
| `upstream/anything-llm/` | 上游源码与本项目在其中的改动，导入记录见 `upstream/UPSTREAM.md` |
| `patches/` | 可提交上游的补丁 0001，以及相对上游的全量补丁 |
| `env/` | 隔离环境：虚拟机、开发容器、应用编排与命令脚本 |
| `services/mock-llm/`、`services/mock-mcp/` | mock 模型端点与 mock 工单系统 |
| `tests/e2e/` | 端到端测试与权限回归矩阵 |
| `demo/` | 中英双语演示文档、33 份企业制度语料（`abc-v1` / `abc-v1-en`）、播种脚本与故障注入脚本 |
| `deploy/cloud-demo/` | 公网沙箱部署脚本、Cloudflare Tunnel 模板、黄金卷快照与每日 `04:00 UTC` 自动重置定时任务 |
| `cli/` | 官方 CLI 的构建脚本与包装 |
| `scripts/` | 补丁的导出与验证 |
| `docs/` | 计划、架构、验证记录、贡献记录与经验记录 |

## 文档

| 文档 | 内容 |
|---|---|
| [启动说明](docs/startup.md) | 前置条件、启动与日常命令、测试命令、升级已有数据、常见问题 |
| [演示路线](docs/demo.md) | 按角色的演示步骤，以及每一步的截图 |
| [架构说明](docs/architecture/architecture.md) | 运行拓扑、身份与访问、权限强制点、文档生命周期、工具调用流程 |
| [一致性策略](docs/architecture/consistency-policy.md) | 更新与删除在各条读取路径上的保证 |
| [威胁模型](docs/architecture/threat-model.md) | 资产、信任边界、19 项威胁的缓解与测试、残余风险 |
| [ADR-0001 底座选型](docs/architecture/adr-0001-base-selection.md) | 在 AnythingLLM、LibreChat、Onyx 之间的取舍与翻转条件 |
| [测试口径](docs/testing.md) | 测试分层；工程测试与模型效果评测的区别 |
| [验收报告](docs/validation/acceptance-report.md) | 验收场景与权限回归矩阵的测试映射和运行结果 |
| [贡献记录](docs/contributions.md) | 复用清单、各单元的改动、上游补丁的边界、后续工作 |
| [环境隔离与接入](docs/operations/environments.md) | `dev`/`test`/`live` 三栈隔离、安全护栏与 Claude / 自部署端点接入步骤 |
| [公网沙箱部署指南](docs/operations/cloud-demo-azure-cloudflare.md) | Azure 学生机 + Cloudflare Tunnel + 每日黄金快照自动重置 + 封顶 API Key |
| [实施计划](docs/plans/2026-11-27-001-feat-enterprise-knowledge-assistant-mvp-plan.md) | 需求、关键技术决策与 17 个实施单元 |
| [经验记录](docs/solutions/) | 已解决问题的记录，按类别存放 |

## 工程方法

这个仓库采用规格先行的 AI 协作流程开发，工具是 [spec-first](https://github.com/leo-kuang-ai/spec-first) 与 Claude Code，`CLAUDE.md` 和 `.claude/` 是它们的项目配置。需求与关键取舍由作者确定，实现与测试由 AI 编码助手在计划的约束下完成，再经自动化审查和可以复现的验证把关。每一步的产物都留在仓库里：

1. **选型**：对三个候选底座做有证据的裁决，写明采纳条件与翻转条件（ADR-0001）。
2. **复现**：先在未修改的上游上跑通主流程，把要补的缺口写成会失败的测试。
3. **计划**：需求、关键技术决策、17 个实施单元与各自的验证方式。
4. **实施**：按单元推进，每个单元都有对应的测试；权限类改动同时进入权限回归矩阵。
5. **审查**：三轮多角色的自动化代码审查。第一轮确认的 13 项发现全部处理；第二轮没有发现达到报告门槛，一条低于门槛的建议也已修复；第三轮针对 v0.1.1 的改动，没有发现。
6. **验证**：16 项检查一次跑完，结果与当时的代码状态绑定，之后只允许文档改动。
7. **沉淀**：过程中解决的问题写成经验记录，供以后复用。

## 参与贡献

这个项目目前由作者一人维护，欢迎通过 Issues 和 Pull Request 参与。仓库新增的部分还没有声明许可（见[许可](#许可)），提交 Pull Request 之前请先在 Issue 里与作者确认授权方式。

- **报告问题**：在 [Issues][issues] 里新建一条，写清复现步骤、预期结果和实际结果，并附上相关日志。复现最好从 `env/bin/app-reset` 之后的干净环境开始。不要贴出 `env/*.env` 里的任何取值。
- **功能建议**：同样提在 Issues 里，说明使用场景。涉及权限模型、或者会扩大对上游改动面的建议，请先讨论再动手。
- **提交改动**：从 `main` 拉分支，完成后发 Pull Request。提交之前请确认：
  - 安装、构建和测试都在隔离环境里进行（`env/bin/dx`），不在主机上全局安装任何东西；
  - 端到端测试、jest 和 lint 全部通过，命令见[启动说明][startup]的“测试”一节；
  - 新增的 `/v1` 路由已经在路由清单测试 [`routeAccessInventory.test.js`][route-inventory] 中登记访问级别，权限相关的改动已经补进权限回归矩阵；
  - 改动 `upstream/anything-llm/` 之后，运行 `scripts/export-patches.sh all` 更新全量补丁；
  - 提交说明使用简体中文，格式为 `类型(范围): 说明`，例如 `feat(api): /v1 增加索引任务重试与模型发现接口`。

## 许可

- 上游 AnythingLLM 以 MIT 许可发布，许可文件原样保留在 [`upstream/anything-llm/LICENSE`](upstream/anything-llm/LICENSE)。
- 本仓库新增的代码与文档尚未单独声明许可。在声明之前，使用、修改或再分发这部分内容，请先取得作者的同意。

<!-- CI 徽章：读取 GitHub Actions 最近一次运行的真实状态 -->
[badge-ci]: https://github.com/createrW/enterprise-knowledge-assistant/actions/workflows/ci.yml/badge.svg
[ci-workflow]: https://github.com/createrW/enterprise-knowledge-assistant/actions/workflows/ci.yml

<!-- 其余徽章：文字固定的静态徽章，不读取任何动态数据 -->
[badge-version]: https://img.shields.io/badge/%E7%89%88%E6%9C%AC-v0.3.0-2563eb
[badge-base]: https://img.shields.io/badge/%E5%BA%95%E5%BA%A7-AnythingLLM%20%40%20b0144700-6d28d9
[badge-node]: https://img.shields.io/badge/%E8%BF%90%E8%A1%8C%E6%97%B6-Node.js%2024-339933?logo=nodedotjs&logoColor=white
[badge-db]: https://img.shields.io/badge/%E6%95%B0%E6%8D%AE%E5%BA%93-SQLite%20%C2%B7%20Prisma-003B57?logo=sqlite&logoColor=white
[badge-vector]: https://img.shields.io/badge/%E5%90%91%E9%87%8F%E5%BA%93-LanceDB-0f766e
[badge-mcp]: https://img.shields.io/badge/%E5%B7%A5%E5%85%B7%E5%8D%8F%E8%AE%AE-MCP-475569?logo=modelcontextprotocol&logoColor=white

<!-- 链接 -->
[issues]: https://github.com/createrW/enterprise-knowledge-assistant/issues
[upstream]: https://github.com/Mintplex-Labs/anything-llm
[upstream-commit]: https://github.com/Mintplex-Labs/anything-llm/commit/b01447009150507ae0cfd1304e3492fcaf2a92d8
[colima]: https://github.com/abiosoft/colima
[devbox-dockerfile]: env/devbox/Dockerfile
[prisma-schema]: upstream/anything-llm/server/prisma/schema.prisma
[arch-topology]: docs/architecture/architecture.md#运行拓扑
[arch-mcp]: docs/architecture/architecture.md#mcp-工具调用
[startup]: docs/startup.md
[demo]: docs/demo.md
[architecture]: docs/architecture/architecture.md
[threat-model]: docs/architecture/threat-model.md
[acceptance]: docs/validation/acceptance-report.md

<!-- 证据：端到端测试文件、路由清单测试与权限回归矩阵 -->
[e2e-00]: tests/e2e/00-smoke.test.mjs
[e2e-12]: tests/e2e/12-api-key-binding.test.mjs
[e2e-20]: tests/e2e/20-v1-access.test.mjs
[e2e-21]: tests/e2e/21-cli-parity.test.mjs
[e2e-30]: tests/e2e/30-indexing.test.mjs
[e2e-31]: tests/e2e/31-update-delete.test.mjs
[e2e-32]: tests/e2e/32-source-locations.test.mjs
[e2e-40]: tests/e2e/40-citations.test.mjs
[e2e-50]: tests/e2e/50-models.test.mjs
[e2e-51]: tests/e2e/51-anthropic-provider.test.mjs
[e2e-60]: tests/e2e/60-mcp-credentials.test.mjs
[e2e-61]: tests/e2e/61-mcp-approval-audit.test.mjs
[e2e-90]: tests/e2e/90-acceptance-matrix.test.mjs
[restart-recovery]: tests/e2e/restart-recovery.sh
[route-inventory]: upstream/anything-llm/server/__tests__/endpoints/api/routeAccessInventory.test.js
[matrix]: docs/validation/acceptance-report.md#附录-a-权限回归矩阵

<!-- 界面截图 -->
[shot-sources]: docs/validation/ui/u16-6-alice-sources-pages.png "带页码的引用"
[shot-viewer]: docs/validation/ui/u16-7-alice-viewer-page2.png "定位原文"
[shot-indexing]: docs/validation/ui/u16-1-admin-replace-retrying.png "索引进度"
[shot-approval]: docs/validation/ui/u16-8-alice-tool-confirm.png "写操作确认"
[shot-logs]: docs/validation/ui/u16-10-alice-call-logs.png "调用记录"
[shot-cross-dept]: docs/validation/ui/u16-11-bob-cross-dept-question.png "跨部门提问"
