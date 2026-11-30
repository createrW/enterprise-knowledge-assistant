# 启动说明

本项目所有的安装、构建、运行与测试都在专属的 Colima 虚拟机 `ckb` 中进行。主机上只需要 Colima 和 Docker CLI，不需要安装 Node、Python 或任何项目依赖。
隔离边界的细节见 [env/README.md](../env/README.md)。

## 前置条件

| 项目 | 要求 |
|---|---|
| 主机 | macOS（已在 Apple Silicon 上验证） |
| Colima | 0.10 或更高（验证版本 0.10.3） |
| Docker CLI | 带 compose 插件（验证版本：Engine 29.5、Compose 5.6）。脚本只在自身进程内使用 context `colima-ckb`，不切换主机的全局 context |
| 资源 | VM 默认 4 vCPU、5 GiB 内存。首次构建需要下载基础镜像与依赖，建议预留 20 GB 磁盘 |
| 端口 | 主机只使用 `127.0.0.1:13001`（AnythingLLM）。13000、13002–13009 预留 |

不会改动主机上已有的其他 Colima profile 或 Docker context。

## Linux 与 CI

以上是默认的 `CKB_RUNTIME=colima` 模式，面向 macOS 本机开发。在 Linux 宿主或 CI 上改用 `CKB_RUNTIME=docker`：脚本不再假设 Colima 存在，也不再设置 `DOCKER_CONTEXT`，直接使用调用者已经配置好的 docker（含 compose 插件），是否可用由调用者负责。`env/bin/vm-up`、`vm-down`、`verify-isolation` 检查的是 Colima 的虚拟机边界，只在 `CKB_RUNTIME=colima` 下使用，`docker` 模式不需要、也会拒绝运行。

```bash
export CKB_RUNTIME=docker
env/bin/app-up     # 直接在当前 docker 上构建并启动，不检查/不需要 Colima VM
env/bin/e2e
```

两种模式下 compose 的项目名、容器名、网络、卷名与端口映射（`127.0.0.1:13001` 等）都不变；容器内用户的 uid/gid 默认取调用者的真实 uid/gid（`id -u`/`id -g`），而不是 Colima 模式沿用的历史默认 501，避免在 CI 运行器上出现属主不匹配的文件。GitHub Actions 的实际用法见 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 与[测试口径的 CI 一节](testing.md#ci)。

## 首次启动

```bash
env/bin/vm-up            # 创建并启动专属 VM（profile ckb），首次约 1–2 分钟
env/bin/app-init         # 生成 env/app.env（JWT_SECRET、SIG_KEY、SIG_SALT）与 env/ckb.env（演示口令、mock 测试令牌、工具凭证）
env/bin/app-up           # 构建并启动应用栈，等待 /api/ping 后立即启用多用户模式；首次构建 AnythingLLM 镜像约 5 分钟
env/bin/seed             # 播种演示数据（部门、用户、文档、模型白名单、MCP 服务与凭证、演示 key）
cli/build.sh             # 在 devbox 中构建官方 CLI（固定 commit 00fcd859，v0.0.13）
env/bin/verify-isolation # 可选：检查隔离边界与端口策略
```

完成后打开 <http://127.0.0.1:13001>。账号与口令：

| 账号 | 角色 | 口令所在 |
|---|---|---|
| `admin` | 管理员 | `env/ckb.env` 的 `CKB_ADMIN_PASSWORD` |
| `alice` | 研发部员工 | `env/ckb.env` 的 `CKB_ALICE_PASSWORD` |
| `bob` | 财务部员工 | `env/ckb.env` 的 `CKB_BOB_PASSWORD` |

界面语言可以在账户设置中切换为中文。演示路线见 [docs/demo.md](demo.md)。

## 环境文件

以下文件都由脚本生成，已被 git 忽略，不要提交：

| 文件 | 生成者 | 内容 |
|---|---|---|
| `env/app.env` | `env/bin/app-init` | 应用密钥与模型端点配置。`SIG_KEY`、`SIG_SALT` 固定后，容器重建时已加密的工具凭证仍然可以解密 |
| `env/ckb.env` | `env/bin/app-init` | 演示账号口令、mock 服务的测试令牌、alice 与 bob 在 mock 工单系统中的凭证 |
| `env/demo-keys.env` | `env/bin/seed` | alice、bob 的演示 API key，供官方 CLI 演示使用。重置环境后由播种重新签发 |

`app-init` 先写临时文件，校验没有残留的 `__GENERATE__` 占位符、三个密钥都不短于 32 个字符之后才改名，失败时不会留下半成品；`app-up` 启动前做同样的校验。

## 日常命令

```bash
env/bin/app-up --no-build   # 不重新构建，直接启动
env/bin/app-up              # 源码有改动时重新构建并启动
env/bin/app-down            # 停止应用容器（保留数据）
env/bin/app-reset           # 清空应用数据（数据库、向量库、上传文件），重新启动并播种
env/bin/seed                # 重复执行是安全的：只补齐缺失的部分；只对演示栈执行，只改动播种自己创建的账号
env/bin/dx <命令>           # 在 devbox 容器中执行命令
env/bin/down [--purge]      # 停止整个 ckb compose 项目；--purge 同时删除 ckb 卷
env/bin/vm-down [--delete]  # 停止 VM；--delete 彻底删除 VM
```

会改动应用栈的脚本（`app-init`、`app-up`、`app-down`、`app-reset`、`seed`、`e2e`、`down`、`demo/faults.sh`、重启恢复测试）彼此互斥：同一时刻只能运行一个，另一个会立即以退出码 75 失败，并说明谁在占用。需要排队时设置 `CKB_LOCK_WAIT=<秒>`。锁在持有的进程（包括它的子进程）结束时自动释放，不会因为脚本被杀而残留。

## 官方 CLI

CLI 的身份完全由 API key 决定。演示 key 在 `env/demo-keys.env` 中：

```bash
set -a; source env/demo-keys.env; set +a
ANYTHING_LLM_API_KEY="$CKB_DEMO_KEY_ALICE" cli/any prompt -w rd "值班交接口令是什么？" < /dev/null
ANYTHING_LLM_API_KEY="$CKB_DEMO_KEY_ALICE" cli/any prompt -w finance "差旅报销审批编号是什么？" < /dev/null   # 被拒绝
```

`cli/any` 在 devbox 中运行 CLI，经内网访问 `http://anythingllm:3001`。员工也可以在 Web 的账户设置中自助创建 key。用法与注意事项见 [cli/README.md](../cli/README.md)。

## 测试

e2e 不需要安装项目依赖。单元测试、lint 与前端构建需要先在 devbox 中安装上游依赖；依赖装在 `ckb_upstream_nm_*` 命名卷中，只需安装一次：

```bash
env/bin/dx bash -lc 'cd upstream/anything-llm && yarn install --frozen-lockfile \
  && (cd server && yarn install --frozen-lockfile) \
  && (cd collector && PUPPETEER_SKIP_DOWNLOAD=true SHARP_IGNORE_GLOBAL_LIBVIPS=true yarn install --frozen-lockfile) \
  && (cd frontend && yarn install --frozen-lockfile) \
  && yarn setup:envs && yarn prisma:setup'
env/bin/dx bash -lc 'cd services/mock-mcp && npm ci'
```

| 目的 | 命令 |
|---|---|
| 端到端（重置、播种后全部运行，约 4 分钟；整次限时 30 分钟，单个测试默认限时 5 分钟） | `env/bin/e2e` |
| 在当前环境只跑一个 e2e 文件 | `env/bin/e2e --no-reset tests/e2e/90-acceptance-matrix.test.mjs` |
| 重启恢复（AE6） | `tests/e2e/restart-recovery.sh` |
| 上游与新增的 jest | `env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest --maxWorkers=2'` |
| lint（server、frontend、collector） | `env/bin/dx bash -lc 'cd upstream/anything-llm && yarn lint:ci'` |
| 翻译校验 | `env/bin/dx bash -lc 'cd upstream/anything-llm && yarn translations:verify'` |
| 前端构建 | `env/bin/dx bash -lc 'cd upstream/anything-llm/frontend && npx vite build'` |
| mock 服务自带测试 | `env/bin/dx bash -lc 'cd services/mock-llm && npm test'`；`env/bin/dx bash -lc 'cd services/mock-mcp && npm test'` |
| 补丁验证（冻结补丁 0001 的哈希、all.patch 与源码树一致、在纯净上游副本上应用并运行 jest） | `scripts/verify-patches.sh` |
| shell 脚本检查（shellcheck） | `scripts/lint-shell.sh` |

测试分层与口径见 [docs/testing.md](testing.md)，最近一次验收结果见 [docs/validation/acceptance-report.md](validation/acceptance-report.md)。

## 可观测

| 项目 | 位置 | 说明 |
|---|---|---|
| 日志 | `docker logs` 中的 JSON 行 | 每行带 `request_id`（与响应头 `X-Request-Id` 相同），启用追踪时还有 `trace_id`。后台任务的服务名为 `bg-worker` |
| 指标 | 内网 `http://anythingllm:9464/metrics` | Prometheus 文本格式，需要 `Authorization: Bearer <CKB_METRICS_TOKEN>`（令牌在 `env/ckb.env`，由 `app-init` 生成）。端口不向主机发布 |
| 就绪检查 | `GET http://127.0.0.1:13001/api/ready` | 公开，只返回布尔值：数据库可查询（`database`）、向量库可连接（`vectorDb`）、索引 worker 心跳在 3 个轮询周期内（`indexWorker`）、本实例持有单实例租约（`lease`）、启动任务已完成且没有在停止（`boot`）。全部通过为 200，否则 503。编排的健康检查与 `app-up` 的等待都用它；`/api/ping` 仍是存活检查 |
| 追踪 | 可选的 Jaeger，界面 `http://127.0.0.1:13002` | `CKB_OBSERVABILITY=1 env/bin/app-up` 时启动并启用追踪；一次对话包含 HTTP 根 span 与检索、模型调用、工具调用的子 span，入站 `traceparent` 会被沿用 |

在 devbox 中抓取一次指标：

```bash
bash -c 'source env/bin/_ckb_env.sh; set -a; source env/ckb.env; set +a; export CKB_DX_PASSENV=CKB_METRICS_TOKEN; \
  env/bin/dx node -e "fetch(\"http://anythingllm:9464/metrics\", { headers: { authorization: \"Bearer \" + process.env.CKB_METRICS_TOKEN } }).then((r) => r.text()).then((t) => console.log(t.split(\"\\n\").filter((l) => l.startsWith(\"ckb_\")).join(\"\\n\")))" < /dev/null'
```

指标目录与每个指标回答的运维问题见计划附录 B；标签只取路由模板、有限枚举值与配置内的名称，不含用户标识。

## 启动、停止与单实例

- **启动顺序**：入口脚本 `env/app/entrypoint.sh`（编排用 `entrypoint` 覆盖上游入口，上游文件不改）先执行数据库迁移，再启动服务端与 collector。服务端注册全部路由后，按顺序执行启动任务：取得单实例租约、旧 key 升级（失败重试 3 次）、上游的数据迁移与初始化、启动索引 worker，全部成功后才开始监听。遥测、上下文窗口预加载、推送通知、Telegram 等依赖外部服务的预热在监听之后执行，失败只记录。
- **单实例租约**：同一份数据（同一个存储卷）同一时刻只允许一个实例运行。租约存放在数据库的 `instance_leases` 表，TTL 60 秒，每 20 秒续约。第二个实例最多等待 70 秒，仍被占用就以退出码 75 退出，日志写明持有者的实例 ID、主机名、启动时间与最后心跳。持有者崩溃来不及释放时，租约在 TTL 内过期，新进程接管并在日志中记下原持有者。只比较本机时钟，多台主机经网络文件系统共用存储的部署不受支持。
- **优雅停止**：`docker stop`（或 `env/bin/app-down`）发出 SIGTERM 后，就绪检查转为 503，服务端停止接收新连接，等待当前索引尝试结束（最多 `SHUTDOWN_GRACE_MS`，默认 30 秒；到时未结束的任务在下次启动时重新入队，不会留下重复 chunk），冲刷追踪、释放租约后以 0 退出，然后入口脚本再停止 collector。编排的 `stop_grace_period` 为 45 秒，服务端自身另有 40 秒的看门狗。
- **进程监督**：服务端或 collector 任一进程退出（崩溃、失去租约），入口脚本就停止另一个并以先退出者的退出码退出，容器由重启策略（`unless-stopped`）拉起。

启动退出码（值班手册在 U15 补全处置步骤）：

| 退出码 | 含义 |
|---|---|
| 0 | 正常停止 |
| 1 | 启动任务失败（例如旧 key 升级连续 3 次失败、端口被占用、数据库不可用），没有开始服务 |
| 75 | 单实例租约被另一个实例占用（启动时等待超时），或运行中失去租约 |
| 78 | 配置错误：入口脚本发现 `STORAGE_DIR` 未设置或项目入口文件缺失；或服务端发现 `JWT_SECRET`、`SIG_KEY`、`SIG_SALT` 缺失、仍为占位符或短于 32 个字符（见下文“安全配置”） |
| 137 | 被 SIGKILL 结束（例如内存超过 `CKB_APP_MEM_LIMIT`，或 collector 被杀后入口脚本以它的退出码退出） |

## 安全配置

- **密钥启动校验**：生产模式下 `JWT_SECRET`、`SIG_KEY`、`SIG_SALT` 任一项缺失、仍是模板占位符 `__GENERATE__` 或上游示例中的公开默认值、或短于 32 个字符，服务端在加载其他模块之前以退出码 78 退出，日志 `[secrets] refusing to start: ...` 写明是哪一项与原因，不输出值。这样就不会出现上游的行为：缺少 `SIG_KEY`/`SIG_SALT` 时悄悄生成新密钥并写回配置，已存的工具凭证从此无法解密。`env/bin/app-init` 生成的是 64 个字符的随机值。开发模式（`NODE_ENV=development`）只告警。
- **限流**：按业务结果计数（多用户模式下登录失败也返回 200），只计失败，超限返回 429、`Retry-After` 与和原有响应兼容的 JSON（登录仍是 `valid:false`），并计入指标 `ckb_rate_limited_total{scope}`。不按账号锁定：换一个来源，同一账号照常可以登录，攻击者无法把管理员锁在门外。计数存在进程内存里，重启后清空。

  | 范围（`scope`） | 计数对象 | 额度 |
  |---|---|---|
  | `login_user` | 来源地址加用户名的登录失败 | 每 15 分钟 10 次 |
  | `login_ip` | 来源地址的登录失败（不同用户名累计） | 每 15 分钟 50 次 |
  | `recover_account`、`reset_password` | 来源地址的口令恢复、重置失败 | 每 15 分钟各 10 次 |
  | `invite_code` | 来源地址查询与接受邀请时的无效邀请码（两者共用额度，查询接口同样能用来猜邀请码） | 每 15 分钟 10 次 |
  | `v1_unknown_key` | 来源地址在 `/v1` 使用实例中不存在的 key（返回 401 的停用等情形不计入） | 每 5 分钟 30 次 |

- **来源地址与代理**：限流按 Express 解析出的来源地址计数，只信任 `TRUST_PROXY` 跳代理（默认 0，即取连接地址）。经反向代理部署时必须设为代理的跳数，否则所有员工共用代理的地址，一个来源的失败会让全员收到 429；生产模式下 `TRUST_PROXY` 为 0 却在请求中看到 `X-Forwarded-For` 时，日志写一次 `[rate-limit] requests carry X-Forwarded-For but TRUST_PROXY is 0`，指标 `ckb_proxy_misconfig` 为 1。反过来，没有代理却设了大于 0 的值，客户端就能用伪造的 `X-Forwarded-For` 换地址绕过限流。演示与测试栈只经 `127.0.0.1` 访问，`compose.app.yml` 默认 `CKB_TRUST_PROXY=1`，以便端到端测试为每个场景指定来源地址。
- **跨域**：`CORS_ALLOWED_ORIGINS`（`compose.app.yml` 取 `CKB_CORS_ALLOWED_ORIGINS`）为空时 `/api` 不返回跨域头，同源提供的网页不受影响，其他网站的脚本读不到响应；需要在其他域名的页面上调用 `/api` 时，填写那些来源（逗号分隔，例如 `https://portal.example.com`）。嵌入组件（`/api/embed`）沿用嵌入配置自己的来源白名单，浏览器扩展（`/api/browser-extension`）与开发模式保持上游行为。会话凭证放在 `Authorization` 头里而不是 cookie，原来的反射式跨域并不能直接造成跨站请求伪造，这一项是纵深防御。
- **文档访问审计**：网页与 `/v1` 的文档内容查看（`document_content_viewed`）与原件下载（`document_original_downloaded`）写入事件日志，带访问者、部门（工作区）、文档、入口（`web` 或 `v1`）、`/v1` 的 key 前缀与关联 ID。同一访问者经同一入口（`/v1` 为同一把 key）查看同一文档，10 分钟内只记一条；原件下载每次都记。同样的内容另写一行结构化日志 `document_access`：上游允许管理员清空事件日志，需要长期留痕时应把应用日志转存到日志平台。

## 备份与恢复

备份是停机一致性快照：`env/bin/backup` 先优雅停止 anythingllm，在一次性容器中把应用卷打包到备份卷 `ckb_backups`，然后重新启动应用（通常十几秒）。

```bash
env/bin/backup                     # 生成 ckb-backup-<UTC 时间>；默认不含密钥
env/bin/backup --include-secrets   # 另写一份 secrets.env（SIG_KEY、SIG_SALT、JWT_SECRET，权限 600）
env/bin/restore --list             # 列出备份（完整 / 没有完成标记）与回滚目录
env/bin/restore <备份 ID>          # 恢复，见下
env/bin/restore --rollback <回滚 ID>       # 恢复后的校验未通过时放回原内容
env/bin/restore --drop-rollback <回滚 ID>  # 确认恢复无误后删除回滚目录
```

- **内容**：数据库、LanceDB、`documents`、`originals`、`comkey`、`plugins`、`assets`、`push-notifications`。模型文件与向量缓存可以重建，不进备份。
- **清单**：每个文件的哈希、归档的哈希、关键表的行数、最近一次迁移、镜像、嵌入引擎与模型、密钥指纹（SHA-256 前 16 个十六进制字符，不含原值）。先写临时目录，再原子改名并写完成标记；没有完成标记的备份不能用于恢复。
- **恢复**：停止应用之前先核对完成标记与哈希（不满足以 2 退出）和密钥指纹（`SIG_KEY` 或 `SIG_SALT` 不同以 3 退出，此时工具凭证将无法解密；确认接受时加 `--accept-undecryptable-credentials`，员工之后需要重新填写凭证）。核对通过后停止应用，把当前内容移到应用卷内的 `.ckb-rollback/<回滚 ID>`，解包并逐一核对文件哈希，启动应用，再自动校验：完整性检查、关键表行数与备份时一致、每个活动文档都有向量且与 LanceDB 行数一致、工具凭证、就绪检查。未通过以 4 退出并给出回滚命令。
- **迁移前快照**：入口脚本发现有待执行的迁移时，先用 `VACUUM INTO` 把数据库快照到应用卷的 `backups/`，保留最近 5 份；快照失败就不迁移。
- **安全**：备份文件 600、目录 700。备份包含全部部门的明文数据，离机存放前必须加密；默认不含密钥，恢复时需要原来的 `env/app.env`，或单独保管的 `secrets.env`。
- 导出到主机目录（例如交给离机加密）：`docker run --rm -v ckb_backups:/backups:ro -v "$PWD/.research/_work:/out" ckb/devbox:node24 tar -C /backups -cf /out/<备份 ID>.tar <备份 ID>`（经 `bash -c 'source env/bin/_ckb_env.sh && ...'` 在本项目的 VM 中执行）。

## 镜像与产物的固定

- 本项目自有的 Dockerfile（`services/mock-llm`、`services/mock-mcp`、`env/devbox`）与编排里的第三方镜像（Jaeger）都按摘要固定。更新时用 `scripts/image-digest.sh <镜像:标签>` 在 devbox 中查询当前摘要，整体替换 `标签@sha256:...`。
- anythingllm 镜像由上游 `docker/Dockerfile` 构建，其基础镜像 `ubuntu:noble-20251013` 是带日期的标签，前端构建阶段的 `node:24-slim` 是浮动标签。上游文件不改，这两处没有按摘要固定；对可复现性有要求的部署，应在自己的镜像仓库中按摘要保存构建出的镜像。
- 官方 CLI 由 `cli/build.sh` 构建：bun 按 `cli/tools/package-lock.json` 中的完整性哈希安装，产物的 sha256 记录在 `cli/index.js.sha256`，构建结果不一致即失败；`cli/any` 与 e2e 运行 CLI 之前都会核对。

## 升级已有数据

本节适用于在已有的 AnythingLLM 数据上部署本项目。演示环境直接用 `env/bin/app-reset` 重建即可，不需要这些步骤。

- 先停止应用并备份整个存储目录（其中有 `anythingllm.db`、`lancedb`、`documents`、`originals`），确认备份的数据库 `PRAGMA integrity_check` 返回 `ok`。
- 迁移 `20261127120000_api_key_user_binding` 会重建 `api_keys` 表，启动时把旧的明文开发者 key 换成哈希。这一步不可逆：回滚只能整体恢复备份并换回旧镜像，单独回退代码会让所有已有 key 失效。
- 多用户模式下，所有已有 key 先停用（返回 401），直到管理员在“设置 -> Developer API”确认归属；部署前通知使用这些 key 的集成方。单用户模式下 key 保持可用。
- 部署后在日志中确认出现一次 `[API KEY UPGRADE] Hashed N legacy developer API key secret(s).`，N 等于升级前的 key 数，再次重启不应再出现。若出现 `Failed to hash legacy developer API keys`，旧 key 会一直不可用，排除原因后重启即会重试。

## 常见问题

| 现象 | 原因与处理 |
|---|---|
| 不确定是否要先执行 `app-init` | `env/bin/app-up` 在缺少 `env/app.env` 或 `env/ckb.env` 时会自动执行 `env/bin/app-init`；已有的文件不会被覆盖 |
| `app-up` 在 180 秒内没有就绪 | 脚本会打印 anythingllm 最近 60 行日志。首次构建较慢时，可以再执行一次 `env/bin/app-up --no-build` |
| 端口 13001 被占用 | 停掉主机上占用该端口的进程。端口策略只允许 13000–13009，可用 `env/bin/verify-isolation` 检查 |
| CLI 一直没有输出 | 官方 CLI 在 stdin 不是终端时会等待管道输入，脚本里调用请加 `< /dev/null` |
| CLI 返回 401 | key 存在，但不能使用：没有绑定用户、员工已停用，或旧 key 尚未经管理员确认归属（错误信息会说明是哪一种）。员工可以在账户设置中重新创建 key |
| CLI 返回 403 | 实例中不存在这把 key：已被吊销、拼写有误，或数据库已被重置。重置后执行 `source env/demo-keys.env` 读取播种重新签发的 key |
| 脚本提示“另一个环境脚本正在运行”（退出码 75） | 另一个改动应用栈的脚本还在运行，提示中写明了它的名称与 pid。等它结束，或设置 `CKB_LOCK_WAIT=<秒>` 排队 |
| `seed` 提示“拒绝播种” | `CKB_BASE_URL` 指向的不是本项目演示栈。确实要播种其他实例时加 `--allow-target=<主机名>` |
| `seed` 提示用户“不是播种创建的账号” | 同名账号不是播种创建的（个人简介没有 `[ckb-demo-seed]` 标记），播种不会改动它的口令与状态。演示栈执行 `env/bin/app-reset` 重建即可 |
| `app-up` 提示启用多用户模式失败 | 脚本已停止 anythingllm，避免留下没有口令的实例。按提示查看日志，排除原因后重新执行 `env/bin/app-up` |
| `app-up` 等待超时，`/api/ready` 返回 503 或连不上 | 服务端在启动任务完成之前不监听。连不上时看日志里的 `[boot]` 与 `[lease]` 行：`the instance lease is held by ...` 表示另一个实例在用同一个存储卷（等待 70 秒后以 75 退出）。能连上而返回 503 时，响应中为 `false` 的那一项就是原因：`database`（数据库不可用）、`vectorDb`（向量库目录不可访问）、`indexWorker`（索引 worker 没有运行）、`lease`（失去租约）、`boot`（启动未完成或正在停止） |
| 容器反复重启，日志有 `lost the instance lease` 或退出码 75 | 有两个实例共用同一个存储卷。停掉多余的那个；同一份数据只能有一个实例 |
| 容器以 78 退出，日志有 `[secrets] refusing to start` | 日志写明了哪一项密钥缺失、仍是占位符或太短。已有数据的实例不要随手生成新的 `SIG_KEY`/`SIG_SALT`：已存的工具凭证会无法解密，应从备份中的 `app.env` 找回原值；全新实例可以删除 `env/app.env` 后重新执行 `env/bin/app-init` |
| 登录提示失败次数过多（HTTP 429） | 同一来源的登录失败超过额度（见“安全配置”）。等待提示的分钟数（响应头 `Retry-After`）后再试。计数只针对这个来源，不会锁定账号 |
| 全体员工同时收到 429 | 来源地址没有区分开：经反向代理部署却没有设置 `TRUST_PROXY`。日志中的 `[rate-limit] ... TRUST_PROXY is 0` 与指标 `ckb_proxy_misconfig` 为 1 可以确认。把 `TRUST_PROXY` 设为代理跳数后重启（重启也会清空计数） |
| 其他域名的页面调用 `/api` 被浏览器以跨域拦截 | `CORS_ALLOWED_ORIGINS` 默认为空。把那个页面的来源加进去后重启；嵌入组件不受影响，它的来源在嵌入配置中设置 |
| 想查某次请求的日志 | 每个响应都带响应头 `X-Request-Id`（错误响应体里的 `requestId` 是同一个值）。应用日志默认是 JSON 行，每行带 `request_id`：`bash -c 'source env/bin/_ckb_env.sh && ckb_app_compose logs --no-log-prefix anythingllm' \| grep <关联 ID>`。需要上游的彩色文本时，启动前设置 `CKB_LOG_FORMAT=text` |
| jest 的 worker 被 SIGKILL | VM 内存只有 5 GiB，应用栈运行时并行 worker 过多会被终止。加 `--maxWorkers=2`，或先执行 `env/bin/app-down` |
| 聊天提示工作区不存在 | 员工只能访问本部门的工作区（研发部 `rd`、财务部 `finance`），这是预期行为 |
| agent 提示缺少工具凭证 | 在账户设置的"工具凭证"中为 `tickets` 设置本人的凭证。演示中只有管理员没有配置 |
