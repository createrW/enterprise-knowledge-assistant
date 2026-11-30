# 上游固定版本记录

`upstream/anything-llm/` 是 AnythingLLM 在固定 commit 上的原样导入，本项目的所有修改都直接在这棵树上进行。相对上游的全部改动由 `scripts/export-patches.sh` 导出到 `patches/`。

本项目不随上游自动更新。何时检查上游是否已与本项目的改动冲突、如何在临时工作区试应用、冲突的处理顺序、以及如何最终升级下表中的固定 commit，见 [docs/operations/upstream-sync.md](../docs/operations/upstream-sync.md)；自动化检查见 `.github/workflows/upstream-drift.yml`。

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/Mintplex-Labs/anything-llm |
| 固定 commit | `b01447009150507ae0cfd1304e3492fcaf2a92d8` |
| 提交时间 | 2026-11-24T09:58:19-08:00 |
| 与最近 release 的距离 | `v1.20.0` 之后第 32 个提交（`git describe`：`v1.20.0-32-gb0144700`） |
| 导入方式 | 在 ckb 容器内对该 commit 执行 `git archive`，原样解包，不保留 `.git` |
| 导入日期 | 2026-11-27 |
| 导入校验 | 1624 个文件，等于该 commit 的 1626 个 `git ls-files` 条目减去 2 个 submodule gitlink；与同一 commit 的 clone 做 `diff -rq` 无差异 |

未导入的 submodule（MVP 不启用 embed 挂件与浏览器扩展，上游 Docker 构建也不依赖二者）：

| 路径 | gitlink |
|---|---|
| `embed` | `a3a2fea57cfc753698110dd0973a607e3209f634` |
| `browser-extension` | `385d36c0807221e6674d1325ef06505746c49ceb` |

官方 CLI 不导入本仓库，而是在隔离环境中从固定源码构建（见 `cli/README.md`）：`Mintplex-Labs/anything-llm-cli` @ `00fcd8592c47e6ee56c71c8afdfb92aad56f7a11`（`v0.0.13`）。

## 复核方式

在隔离环境中，从 GitHub 重新取同一 commit 并与导入树逐文件比较（不含本项目已做的修改时，应无差异）：

```bash
env/bin/dx bash -lc 'set -e; T=$(mktemp -d); cd $T; git init -q; \
  git remote add origin https://github.com/Mintplex-Labs/anything-llm.git; \
  git -c http.version=HTTP/1.1 fetch -q --depth 1 origin b01447009150507ae0cfd1304e3492fcaf2a92d8; \
  mkdir p; git archive FETCH_HEAD | tar -x -C p; \
  diff -rq --exclude=node_modules p /workspace/upstream/anything-llm'
```

导出本项目对上游的改动：

```bash
scripts/export-patches.sh all                       # 全部改动 -> patches/all.patch
scripts/export-patches.sh <名称> <路径> [<路径>...]  # 只导出指定路径 -> patches/<名称>.patch
```
