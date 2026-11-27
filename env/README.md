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
env/bin/app-up [--no-build]   # 构建并启动应用栈，等待 /api/ping
env/bin/seed                  # 幂等播种演示数据（含模型白名单、MCP 服务与授权、工具凭证；演示 key 写入 env/demo-keys.env）
env/bin/e2e [--no-reset] [glob]  # 先 app-reset（清空、构建、启动、播种）再运行 e2e；--no-reset 直接在当前环境上运行
env/bin/app-down              # 停止并移除应用容器（保留数据卷）
env/bin/app-reset             # 清空应用存储卷后重新启动并播种
```

devbox 镜像的定义（`env/devbox/Dockerfile`）改动之后，已有的容器不会自动更新：先执行 `env/bin/down`，再执行任意一条 `env/bin/dx` 命令，容器就会用新镜像重建；应用栈随后用 `env/bin/app-up` 启动，数据卷不受影响。

## 端口分配

| 端口（主机 127.0.0.1） | 用途 |
|---|---|
| 13001 | AnythingLLM（Web 与 API） |
| 13000、13002-13009 | 预留 |

mock 模型服务、collector 和 devbox 都不向主机发布端口，只在 `ckb-net` 内网中按服务名访问。
