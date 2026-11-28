# ckb 隔离环境

本项目的所有安装、上游 clone、构建、测试与服务运行，都只在专属环境中进行，与主机及其他项目环境隔离。

## 隔离边界

| 层 | 隔离方式 | 验证 |
|---|---|---|
| 虚拟机 | 专属 Colima profile `ckb`（独立 VM、独立 Docker 引擎、独立磁盘） | `env/bin/verify-isolation` 输出引擎名 `colima-ckb` |
| 文件系统 | VM 只挂载本仓库目录；容器内看不到主机 home | 同上，"VM 仅挂载本仓库" |
| Docker context | 脚本只在自身进程内设置 `DOCKER_CONTEXT=colima-ckb`，不切换主机全局 context | 同上，打印主机全局 context |
| 容器资源 | compose 项目名 `ckb`，网络 `ckb-net`，卷 `ckb_*` | 同上，只列出带 `com.docker.compose.project=ckb` 标签的资源 |
| 端口 | 只允许 `127.0.0.1:13000-13009` 暴露到主机 | 同上，端口策略检查（违规则退出码非 0） |
| 工具链 | node 24 / yarn / npm / python 均在 devbox 镜像内；npm 全局前缀与缓存在容器卷中 | `env/bin/dx node -v` |
| 容器内的 git | devbox 镜像在系统级配置中声明信任 `/workspace`。仓库经 virtiofs 挂载，属主会随查询进程变化，不声明的话 git 会间歇地报 dubious ownership | `env/bin/dx git config --system --get-all safe.directory` 输出 `/workspace` |
| 上游依赖 | `upstream/anything-llm` 下四处 `node_modules` 挂在 `ckb_upstream_nm_*` 命名卷中，不写入主机工作树 | `ls upstream/anything-llm/server/node_modules` 在主机上为空目录 |

主机侧只使用：编辑本仓库文件、对本仓库执行 git、docker/colima CLI，以及 Claude Code 的 spec-first hooks（`.claude/hooks/*`，属于开发宿主而非项目运行时）。

## 常用命令

```bash
env/bin/vm-up                 # 启动专属 VM（首次会创建）
env/bin/dx <cmd>              # 在 devbox 容器内执行命令，例如 env/bin/dx yarn --version
env/bin/verify-isolation      # 输出隔离边界事实并做机械检查
env/bin/down [--purge]        # 停止 ckb compose 项目；--purge 同时删除 ckb 卷
env/bin/vm-down [--delete]    # 停止专属 VM；--delete 彻底删除 VM

env/bin/app-init              # 一次性生成 env/app.env（随机密钥）与 env/ckb.env（演示口令、mock 测试令牌）
env/bin/app-up [--no-build]   # 构建并启动应用栈，等待 /api/ping 后立即启用多用户模式（失败时停止 anythingllm）
env/bin/seed [--allow-target=<主机名>]  # 幂等播种演示数据（含模型白名单、MCP 服务与授权、工具凭证；演示 key 写入 env/demo-keys.env）
                              # 只对演示栈执行；只同步播种自己创建的账号（个人简介带 [ckb-demo-seed] 标记）的口令
env/bin/e2e [--no-reset] [glob]  # 先 app-reset（清空、构建、启动、播种）再运行 e2e；--no-reset 直接在当前环境上运行
                              # 整次限时 CKB_E2E_TIMEOUT_S（默认 1800 秒），单个测试默认限时 CKB_E2E_TEST_TIMEOUT_MS（300000）
env/bin/app-down              # 停止并移除应用容器（保留数据卷）
env/bin/app-reset             # 清空应用存储卷后重新启动并播种
```

### 脚本互斥与写入方式

- 会改动应用栈的脚本（`app-init`、`app-up`、`app-down`、`app-reset`、`seed`、`e2e`、`down`、`demo/faults.sh`、`tests/e2e/restart-recovery.sh`）通过 `_ckb_env.sh` 的 `ckb_lock` 互斥。锁文件是 `env/.ckb-env.lock`，占用者写在 `env/.ckb-env.lock.owner`。
- 锁用内核的 `flock(2)` 实现：主机有 `flock` 命令时直接用，否则（macOS 默认）用系统自带的 perl 调用。持锁进程及其子进程全部结束时锁自动释放，不会残留。
- 子脚本继承父脚本的锁（例如 `e2e` 调用 `app-reset`，后者再调用 `app-up` 与 `seed`），不会自己等自己。
- 锁被占用时立即以退出码 75 失败；`CKB_LOCK_WAIT=<秒>` 表示最多排队等待这么久。`env/bin/dx` 不加锁，可以随时用来运行 jest 等命令。
- `env/app.env`、`env/ckb.env`、`env/demo-keys.env` 与补丁文件都先写同目录的临时文件，校验通过后再改名，中途失败时原文件保持完整。

devbox 镜像的定义（`env/devbox/Dockerfile`）改动之后，已有的容器不会自动更新：先执行 `env/bin/down`，再执行任意一条 `env/bin/dx` 命令，容器就会用新镜像重建；应用栈随后用 `env/bin/app-up` 启动，数据卷不受影响。

## 端口分配

| 端口（主机 127.0.0.1） | 用途 |
|---|---|
| 13001 | AnythingLLM（Web 与 API） |
| 13002 | Jaeger 界面（可选，仅在 `CKB_OBSERVABILITY=1` 时启动） |
| 13000、13003-13009 | 预留 |

AnythingLLM 的内部指标端口 9464 只在 `ckb-net` 内网可达，不向主机发布。

## 运行约束（compose.app.yml）

| 服务 | 约束 |
|---|---|
| anythingllm | 项目自有入口 `app/entrypoint.sh`（只读挂载）、`init: true`、`stop_grace_period: 45s`、`restart: unless-stopped`、内存上限 `CKB_APP_MEM_LIMIT`（默认 2g）、`no-new-privileges`、uid/gid 取 `CKB_UID`/`CKB_GID`（默认 501）、等 mock 服务健康后再启动；限流信任的代理跳数 `CKB_TRUST_PROXY`（默认 1，只适用于经 `127.0.0.1` 访问的演示与测试栈）、跨域来源 `CKB_CORS_ALLOWED_ORIGINS`（默认为空），含义见 [docs/startup.md](../docs/startup.md#安全配置) |
| mock-llm-a、mock-llm-b、mock-mcp | `init: true`、`restart: unless-stopped`、内存上限 128m、`no-new-privileges`、去掉全部 capability、健康检查 |
| jaeger（可选） | 内存上限 256m、`no-new-privileges`、去掉全部 capability |
| devbox | `init: true`、`no-new-privileges`；只读挂载备份卷 `ckb_backups` 到 `/backups` |

命名卷：`ckb_app_storage`（应用数据，含迁移前快照 `backups/` 与恢复时的回滚目录 `.ckb-rollback/`）、`ckb_backups`（`env/bin/backup` 的输出）。备份与恢复见 [docs/startup.md](../docs/startup.md#备份与恢复)。

mock 模型服务、collector 和 devbox 都不向主机发布端口，只在 `ckb-net` 内网中按服务名访问。
