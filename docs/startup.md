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

## 首次启动

```bash
env/bin/vm-up            # 创建并启动专属 VM（profile ckb），首次约 1–2 分钟
env/bin/app-init         # 生成 env/app.env（JWT_SECRET、SIG_KEY、SIG_SALT）与 env/ckb.env（演示口令、mock 测试令牌、工具凭证）
env/bin/app-up           # 构建并启动应用栈，等待 /api/ping；首次构建 AnythingLLM 镜像约 5 分钟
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

## 日常命令

```bash
env/bin/app-up --no-build   # 不重新构建，直接启动
env/bin/app-up              # 源码有改动时重新构建并启动
env/bin/app-down            # 停止应用容器（保留数据）
env/bin/app-reset           # 清空应用数据（数据库、向量库、上传文件），重新启动并播种
env/bin/seed                # 重复执行是安全的：只补齐缺失的部分
env/bin/dx <命令>           # 在 devbox 容器中执行命令
env/bin/down [--purge]      # 停止整个 ckb compose 项目；--purge 同时删除 ckb 卷
env/bin/vm-down [--delete]  # 停止 VM；--delete 彻底删除 VM
```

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
| 端到端（重置、播种后全部运行，约 4 分钟） | `env/bin/e2e` |
| 在当前环境只跑一个 e2e 文件 | `env/bin/e2e --no-reset tests/e2e/90-acceptance-matrix.test.mjs` |
| 重启恢复（AE6） | `tests/e2e/restart-recovery.sh` |
| 上游与新增的 jest | `env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest --maxWorkers=2'` |
| lint（server、frontend、collector） | `env/bin/dx bash -lc 'cd upstream/anything-llm && yarn lint:ci'` |
| 翻译校验 | `env/bin/dx bash -lc 'cd upstream/anything-llm && yarn translations:verify'` |
| 前端构建 | `env/bin/dx bash -lc 'cd upstream/anything-llm/frontend && npx vite build'` |
| mock 服务自带测试 | `env/bin/dx bash -lc 'cd services/mock-llm && npm test'`；`env/bin/dx bash -lc 'cd services/mock-mcp && npm test'` |
| 补丁验证（在纯净上游副本上应用并运行 jest） | `scripts/verify-patches.sh` |

测试分层与口径见 [docs/testing.md](testing.md)，最近一次验收结果见 [docs/validation/acceptance-report.md](validation/acceptance-report.md)。

## 常见问题

| 现象 | 原因与处理 |
|---|---|
| 不确定是否要先执行 `app-init` | `env/bin/app-up` 在缺少 `env/app.env` 或 `env/ckb.env` 时会自动执行 `env/bin/app-init`；已有的文件不会被覆盖 |
| `app-up` 在 180 秒内没有就绪 | 脚本会打印 anythingllm 最近 60 行日志。首次构建较慢时，可以再执行一次 `env/bin/app-up --no-build` |
| 端口 13001 被占用 | 停掉主机上占用该端口的进程。端口策略只允许 13000–13009，可用 `env/bin/verify-isolation` 检查 |
| CLI 一直没有输出 | 官方 CLI 在 stdin 不是终端时会等待管道输入，脚本里调用请加 `< /dev/null` |
| CLI 返回 401 | key 未绑定用户、员工已停用，或旧 key 尚未经管理员确认归属。员工可以在账户设置中重新创建 key |
| 重置后 CLI 的 key 失效 | `app-reset` 清空了数据库，播种会重新签发，重新执行 `source env/demo-keys.env` |
| jest 的 worker 被 SIGKILL | VM 内存只有 5 GiB，应用栈运行时并行 worker 过多会被终止。加 `--maxWorkers=2`，或先执行 `env/bin/app-down` |
| 聊天提示工作区不存在 | 员工只能访问本部门的工作区（研发部 `rd`、财务部 `finance`），这是预期行为 |
| agent 提示缺少工具凭证 | 在账户设置的"工具凭证"中为 `tickets` 设置本人的凭证。演示中只有管理员没有配置 |
