---
title: 落地后续整合报告（T1–T5 五分支合入，磁盘与 collector 环境故障排查，补丁重导出，最终 CI）
role: integrate（codex-ckb-integrate）
worktree: /Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-integrate
branch: codex/ckb-integrate
colima_profile: ckb-integrate
baseline: 687cc16
date: 2026-11-30
status: 待独立审核；本角色不自行标记本轮通过
---

# 92 — 落地后续整合报告

## 0. 范围核实

T1–T5 五个分支合入前已核实文件范围零重叠：T1 2 个测试文件、T2 5 个文件（端点+toolCall+2 测试+报告）、T3 1 个文件（通过 worktree diff 提取）、T4 1 个文件（根级 `CHANGELOG.md`）、T5 6 个纯前端文件。五次合并全部按序执行，**无一次冲突**，与预期一致。

## 1. 最终提交序列

**最终 SHA：`66c08565fb7a34ecadcd595bad0edc3ae920748a`**（基于 `687cc16`）。

| # | commit | 内容 | 命令/方式 | 退出码 |
|---|---|---|---|---|
| 1 | `48c04d5` | merge：并入 T1（`fix/baseline-test-failures` @ `9363112`，修 `mcpServers.test.js`/`effectiveModel.test.js` 两项基线既有 jest 失败） | `git merge --no-ff` | 0，无冲突 |
| 2 | `e508486` | merge：并入 T2（`fix/n3-credential-unavailable` @ `482df60`，N3 凭证 unavailable 字段 + 9.6 文案修复 `4c00d3d`） | `git merge --no-ff` | 0，无冲突 |
| 3 | `7d7cefd` | merge：并入 T3（`docs/openapi-errorkind`，openapi.json 补 `errorKind` 字段说明） | **非常规**：该分支在 `687cc16` 之上无新提交，真实改动在 `docs-openapi-errorkind` worktree 的未提交状态；按 S1 阶段先例，只读提取 diff 后在本分支应用并提交，commit message 已注明"非一次 git merge" | 0 |
| 4 | `6405921` | merge：并入 T4（`docs/post-landing-followups` @ `98e2e1d`，CHANGELOG 补漏审批卡防重复提交条目 + 订正一处 R1/R2 标签错误） | `git merge --no-ff` | 0，无冲突 |
| 5 | `74aa83b` | docs(handoffs)：补入 T4 交付报告（此前遗留在工作区未提交） | 直接提交 | 0 |
| 6 | `b4c29fc` | merge：并入 T5（`feat/account-modal-unavailable` @ `dc9d7ad`，账户设置页接入 T2 的 unavailable 字段） | `git merge --no-ff` | 0，无冲突 |
| 7 | `66c0856` | chore(patches)：重新导出全量补丁（合入 T1–T5 后） | 见第 4 节 | 0 |

## 2. 各步骤范围内验证

| 步骤 | 验证方式 | 结果 |
|---|---|---|
| T1 后 | `mcpServers.test.js` + `effectiveModel.test.js` | 2 suites / 71 tests 全过 |
| T2 后 | `mcpCredentials.test.js` + `utils/MCP/*` | 9 suites / 121 tests 全过 |
| T3 后 | `node -e "JSON.parse(...)"` 校验 openapi.json | `paths: 74`，纯文档改动，无需 jest |
| T5 后 | `yarn translations:verify` + `yarn build`（`NODE_OPTIONS=--max-old-space-size=2048`） | 均成功 |

## 3. 全量 jest 验证

首次尝试全量 `server` jest 在容器默认内存（3 GiB）下因堆内存不足崩溃（exit 134 / exit 137）。将 `ckb-integrate` 这个**专属** Colima VM 临时从 3 GiB 扩容到 **6 GiB**（`colima stop --profile ckb-integrate` → `colima start --profile ckb-integrate --cpus 4 --memory 6 --disk 30`，未改动共享 `ckb`/`qiyegd` profile），扩容后：

```
cd upstream/anything-llm && npx jest --maxWorkers=2
```
→ **149/149 suites，2890/2890 tests，退出码 0**，证实 T1 确实修掉了此前连续多轮复现的两项基线既有失败。

## 4. 补丁收尾：两处环境故障排查与修复

### 4.1 `export-patches.sh` 输出陈旧内容：磁盘写满

`scripts/export-patches.sh all` 间歇性报 `fatal: Out of memory, malloc failed (tried to allocate 18446744071743080257 bytes)`（exit 128），即使成功退出也输出陈旧内容（`281 files / 40343 insertions`，不含 T1 特征串 `mcp-servers-test-db-`）。

**根因定位**（容器内 `df -h /` 显示 `100%` 用满）：

1. `/tmp` 下堆积 4 个此前失败尝试遗留的临时目录，共 **7.4G**（脚本的 `trap` 清理在进程被硬性中断时未能触发）。
2. `upstream/anything-llm/core` 是一个 **1.9G 的 ARM64 ELF core dump 文件**（`file` 命令确认），未被任何 commit 追踪、也不在 `.gitignore` 覆盖范围内（`git status` 显示 `??` 而非 `!!`）。`export-patches.sh` 的 `tar --exclude=node_modules` 不会排除它，每次尝试都会把它复制进临时目录并让 git 当作新增二进制文件处理，是磁盘反复写满的直接元凶。

**修复**：清理 `/tmp` 残留（释放 7.4G）、删除 `upstream/anything-llm/core`（确认为崩溃产物，非任何分支改动，删除安全）。磁盘恢复到 `75%`/`6.9G` 可用。

**重新导出**：
```
scripts/export-patches.sh all
```
→ `281 files changed, 40557 insertions(+), 1719 deletions(-)`，耗时 2.2 秒。通过签名串核对确认内容正确完整：
- T1 特征串 `mcp-servers-test-db-`：1 处
- T2：`mcpServers/index.js`、`utils/MCP/index.js` 均在 diff 中，`unavailable` 共 178 处
- T3：`errorKind` 共 52 处
- T5：`AccountModal/index.jsx` 在 diff 中
- T4 的 `CHANGELOG.md` **不在** diff 中——这是预期行为，因为该文件是项目根级文件，不在 `export-patches.sh` 诊断的 `upstream/anything-llm/` 子树范围内

`scripts/export-patches.sh --check all` → 一致，退出码 0。`patches/frozen.sha256`（0001 冻结补丁）未变。

### 4.2 `scripts/verify-patches.sh` 首次暴露 16 个 collector 测试失败：定位为本地沙箱限制

`scripts/verify-patches.sh`（将 `all.patch` 应用到全新纯净上游副本后跑全量 jest，覆盖 server+collector+frontend 共 167 个 suite——比第 3 节仅验证过的 "server-only 149 个" 范围更广）首次运行暴露 **16 个 collector suite 失败**，且两次重跑结果逐字相同（确定性，非随机 flaky）。

**诊断过程**：

1. 直接在已验证过的真实 checkout 上单独跑这几个 collector 测试，复现同样失败，排除"仅沙箱符号链接机制导致"的假设。
2. 真实报错全部是 `Cannot find module 'ignore'/'uuid'/'fix-path'/'@langchain/community'/...`——`collector/node_modules` 当时是**完全空目录**（0 个包），而非部分缺包。
3. 补装依赖（`PUPPETEER_SKIP_DOWNLOAD=true SHARP_IGNORE_GLOBAL_LIBVIPS=true yarn install --frozen-lockfile`，与 CI 参数一致）失败于 `git ls-remote`（collector 声明了一个 git+https 依赖 `epub2-static`），报 `fatal: not a git repository: /Users/zy/.../company_know_base/.git/worktrees/codex-ckb-integrate`。
4. 根因：本 worktree 的 `/workspace/.git` 是一个指向宿主机绝对路径的 worktree 指针文件，该路径未挂进容器，任何从容器内 `/workspace` 任意子目录发起的 git 调用（包括 yarn 为解析 git 依赖而 shell 出去的 `git ls-remote`）在 git 的仓库发现阶段就会硬失败——这是 worktree + 容器 bind-mount 组合的结构性限制，**与 T1–T5 任何改动无关**。
5. 交叉验证：独立分支 `ci/integration-final`（非本角色产物，SHA `2611f5e`，不是 `687cc16` 的祖先）在真实 CI（非 worktree，`actions/checkout` 产生真实 `.git` 目录）上跑同样的 167-suite 全量 jest 范围，collector 全部通过，**仅有** `mcpServers.test.js`/`effectiveModel.test.js` 两项失败——正是 T1 要修的那两项。证实 collector 失败是本地 worktree 沙箱特有现象，CI 不会复现。

**临时工作区**（仅用于获得本地验证证据，操作全程局限于容器自身隔离文件系统、不触碰宿主机任何路径）：以 root 身份在容器内按 `/Users/zy/.../company_know_base/.git/worktrees/codex-ckb-integrate` 路径手工搭建一个结构最小但合法的空 git 仓库（`git init` + 补齐 `HEAD`/`commondir`/`gitdir`），使 git 的仓库发现校验能通过，从而让 `git ls-remote` 真正联网取到 `epub2-static` 的 refs。随后 `yarn install` 成功，`collector/node_modules` 从 0 个包变为 **516 个包**。验证完成后**已用 root 清理该 stub**（`rm -rf /Users`），容器内 `/workspace` 的 git 行为已确认恢复为清理前的状态（重新报 `not a git repository`），证明未引入持久污染；`collector/node_modules` 卷本身不受 stub 清理影响，仍为 516 个包。

**最终验证**：
```
scripts/verify-patches.sh
```
→ 四项检查全部通过：
1. 冻结补丁 `0001` 哈希未变
2. `all.patch` 与当前源码树一致（`281 files / 40557 insertions / 1719 deletions`）
3. 冻结补丁可干净应用于纯净上游
4. `all.patch` 应用于全新纯净上游副本后跑全量 jest：**166 passed / 1 skipped，167 total suites；3398 passed / 5 skipped，0 failed**（与基线既有的 5 项跳过数量一致），**退出码 0**

日志中出现的 `SQLITE_BUSY`、`Failed to scrape ...`（net::ERR_FAILED）均为测试主动验证错误处理路径时的预期 `console.error` 输出，不是失败断言。

### 4.3 提交

```
git commit patches/all.patch
```
→ `66c0856`，`1 file changed, 403 insertions(+), 180 deletions(-)`（相对此前陈旧版本）。

## 5. 最终 CI

推到全新分支 `ci/post-landing-green`（与既往分支名均不同，避免 doc-only 误判），触发 run：

**Run**：[`46385616514`](https://github.com/createrW/enterprise-knowledge-assistant/actions/runs/46385616514)，`conclusion: success`，`2026-11-30T08:53:51Z`–`09:08:19Z`（约 14.5 分钟），`headSha: 66c08565fb7a34ecadcd595bad0edc3ae920748a`。

| 作业 | 结论 | 耗时 |
|---|---|---|
| changes | ✓ success | 6s |
| lint | ✓ success | 3m21s |
| unit | ✓ success | 2m16s |
| patches | ✓ success | 2m29s |
| e2e | ✓ success | 14m15s |

**五个作业全部通过**，与预期一致：T1 对两项基线既有 jest 失败的修复在真实 CI 上确认生效（`unit`、`patches` 均转绿），其余三个分支的改动未引入任何回归。

## 6. 未关闭事项

- **Colima profile `ckb-integrate` 仍处于临时扩容状态**（3 GiB → 6 GiB 内存，CPU/磁盘未变）。是否缩回、或保留给后续角色使用，留给 review 窗口决定；本次未自行缩回。
- **collector 的 git+https 依赖解析问题是本 worktree 容器环境的结构性限制，未做永久修复**，只是为了获得一次本地验证证据而临时搭建、随后已清理的 stub。若该容器未来被重建或 `collector` 的 node_modules 命名卷被清空，再次执行需要安装 collector 依赖的操作（如重跑 `scripts/verify-patches.sh` 或 `scripts/ci/unit.sh` 等价命令）时会再次触发同样的 `git ls-remote` 失败。这不影响 CI（CI 使用真实 clone，不是 worktree），但会影响下一位在**本 worktree**里工作的角色。是否需要在 `env/` 基础设施层面给出正式修复（例如额外挂载主仓库的 `.git`，或让 compose 对 worktree 场景更健壮），留给 review 窗口判断；本次未改动任何 `env/` 下的受控文件。
- `.handoff/HANDOFF.md`（v4，不进 git）尚未反映本轮五分支合并与最终 CI 结果，用户未明确要求更新，未主动做。
- 本次未推送到 `main`、未合并进任何角色分支、未删除任何分支、未触碰 `company_know_base` 主 worktree。分支 `ci/post-landing-green` 按惯例保留，未删除。

**本角色不自行标记本轮集成为"通过"**，最终 SHA `66c08565fb7a34ecadcd595bad0edc3ae920748a` 连同本报告、CI 运行 `46385616514` 交由 review 窗口做最终裁定。
