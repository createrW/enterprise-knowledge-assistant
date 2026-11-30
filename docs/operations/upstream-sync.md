# 跟进上游

本项目在固定的上游 commit 上二次开发（见 [upstream/UPSTREAM.md](../../upstream/UPSTREAM.md)），不随上游自动更新。本文档说明何时、如何检查上游是否已经与本项目的改动冲突，以及冲突时如何处理、如何最终升级固定提交。

## 何时跟进

- **每周自动**：`.github/workflows/upstream-drift.yml` 每周一检查一次上游默认分支的最新 commit，结果写入该次运行的作业摘要；检查到冲突时作业以失败结束，便于在 GitHub Actions 列表中一眼看到。
- **按需手动**：上游发布新版本（尤其是修复安全问题的版本）、或计划主动升级固定提交之前，手动触发同一个工作流（`workflow_dispatch`，可指定任意 commit），或在本地直接运行 `scripts/upstream-sync.sh <commit>`。
- 两种情况都只是"检查"，不会改动当前工作树、不会自动升级固定提交。

## 如何在临时工作区试应用

`scripts/upstream-sync.sh <上游 commit> [补丁文件]` 做的事：

1. 在一次性的临时 git 仓库里取冻结基线（`upstream/UPSTREAM.md` 中记录的固定 commit）的树，提交一次——这一步只是为了让补丁里 `index` 行引用的旧版本内容在本地对象库里能被找到，供第 3 步的三方合并使用。
2. 取待检查的上游 commit 的树，覆盖式替换当前内容，再提交一次（`--allow-empty`，即使与基线完全相同也要有独立的提交）。
3. 对这个新提交的树执行 `git apply --index --3way` 应用指定的补丁文件（默认 `patches/all.patch`，即本项目相对基线的全部改动）：
   - 能用简单上下文匹配的文件直接应用；
   - 匹配不上但能找到旧版本 blob 的文件，走三方合并，自动调和的部分不算冲突；
   - 真正无法调和的文件留下冲突标记，被 `git diff --diff-filter=U` 识别并在输出里列出文件名。
4. 全部应用且没有冲突文件时，复用 `upstream/anything-llm` 已安装的依赖，在这棵合并后的临时树上跑一遍 `jest`（`SKIP_JEST=1` 跳过这一步）。jest 的结果只打印出来供参考，不影响退出码：本仓库的 jest 里有与"补丁还能不能用"无关的既有 flaky、依赖外网的用例，每周的漂移检查只应该因为补丁真的应用不上而变红。

整个过程只在 `mktemp -d` 的临时目录里进行，不touch 当前工作树、不需要本地事先有上游仓库的 clone（没有时按需从 GitHub 浅取对应 commit）。退出码：`0` 干净应用（不代表 jest 一定通过）；`1` 有冲突，或补丁根本应用不上；`2` 用法错误或取不到指定的上游 commit。

```bash
scripts/upstream-sync.sh b01447009150507ae0cfd1304e3492fcaf2a92d8          # 对冻结基线本身跑一遍（回归用）
scripts/upstream-sync.sh <上游最新 commit>                                 # 真正的漂移检查
SKIP_JEST=1 scripts/upstream-sync.sh <上游最新 commit> patches/0001-user-scoped-api-keys.patch   # 只检查某一个补丁能否应用，不跑 jest
```

## 冲突的处理顺序

出现冲突文件时，按下面的顺序处理，顺序本身就是取舍：

1. **先确认冲突是否触及本项目新增的安全语义**（鉴权、限流、密钥校验、访问审计、权限隔离等——即 `docs/architecture/threat-model.md` 列出的那些点）。触及时，**优先保留本项目这一侧的语义**，必要时手动改写上游那一侧的新代码来适配，而不是接受上游版本、削弱或移除已有的防护。
2. 不触及安全语义、纯粹是上游重构或重命名导致的上下文不匹配：按上游的新结构手动调整补丁对应的 hunk，保持改动的行为不变。
3. 调整完成后，在**真实的 `upstream/anything-llm` 工作树**（不是临时目录）里重新生成对应补丁：`scripts/export-patches.sh all`（或只针对改动的路径），再用 `scripts/verify-patches.sh` 做完整校验。
4. 无法在合理时间内调和的冲突：记录在 `docs/contributions.md` 的后续工作里，说明具体冲突点与阻塞原因，继续使用当前的固定提交，不升级。

## 全量验证

调和冲突、重新导出补丁之后，升级固定提交之前，必须完整跑一遍（而不只是 `upstream-sync.sh` 里那一次快速 jest）：

- `env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest --maxWorkers=2'`
- `env/bin/e2e`（含播种与全部端到端测试）
- `tests/e2e/restart-recovery.sh`、`tests/e2e/lease-conflict.sh`、`tests/e2e/backup-restore.sh`
- `scripts/verify-patches.sh`
- `scripts/lint-shell.sh`

全部通过、且[验收报告](../validation/acceptance-report.md)里的场景重新核对无误后，才认为这次上游升级可以合入。

## 更新固定提交与基线标签

确认可以合入后：

1. 用新的上游 commit 替换 `upstream/anything-llm/` 的内容（与首次导入同样的方式：`git archive` 解包、不保留 `.git`）。
2. 更新 [upstream/UPSTREAM.md](../../upstream/UPSTREAM.md) 的固定 commit、提交时间、导入日期与导入校验结果。
3. 重新生成 `patches/all.patch`（`scripts/export-patches.sh all`）；补丁 0001 若受影响也一并重新生成并更新 `patches/frozen.sha256`。
4. 打一个新的基线标签（命名沿用 `upstream-baseline-<commit 前 8 位>` 的约定，参考既有的 `upstream-baseline-b0144700`）。
5. 提交信息注明这是一次上游跟进（`chore(upstream): 跟进上游到 <commit 前 8 位>`），并在提交说明或 `docs/contributions.md` 里记录这次跟进处理了哪些冲突、采用了第几条处理顺序。
