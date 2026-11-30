---
title: 集成收尾报告（frontend + 9.1 合入，N1/N2 修复，补丁与 CHANGELOG 收尾，最终 CI）
role: integrate（codex-ckb-integrate）
worktree: /Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-integrate
branch: codex/ckb-integrate
colima_profile: ckb-integrate
baseline: 63b1f80
date: 2026-11-30
status: 待独立审核；本角色不自行标记本轮通过
---

# 91 — 集成收尾报告

## 0. 前置检查（均满足，未绕过）

| 检查项 | 结果 |
|---|---|
| `codex/ckb-security-post-approval-recheck` 有固定 SHA | 满足：`424d7db`，基于 `a24b034`，`git diff --stat a24b034 424d7db` 确认只改 `toolCall.js`、`credentialVersion.test.js`、`toolCall.hardening.test.js` 与其自身报告 4 个文件 |
| N1（`backup-restore.sh` 硬编码"最新迁移是 instance_leases"） | **开工时核实为未修**（第 182-186 行仍是旧版本），按指令"先修它再继续"——修复过程与验证见第 2 节 |

## 1. 最终候选 SHA 与提交序列

**最终 SHA：`2611f5ece464a8c48cf06f359e6f14ff52a94ae2`**（在上一轮候选 `a24b034` 之上）。

| # | commit | 内容 | 命令 | 退出码 |
|---|---|---|---|---|
| 1 | `6fd1de9` | merge: 并入 `codex/ckb-frontend` | `git merge codex/ckb-frontend --no-ff` | 0，无冲突，36 文件 +672/−33（与预演一致） |
| 2 | `e448659` | fix(test): N1 | 见第 2 节 | 0 |
| 3 | `0b1e306` | merge: 并入 `codex/ckb-security-post-approval-recheck`（9.1） | `git merge codex/ckb-security-post-approval-recheck --no-ff` | 0，无冲突，4 文件 +450/−19 |
| 4 | `24e4051` | fix(docs): N2（两处小缺陷） | 见第 3 节 | 0 |
| 5 | `b620d64` | chore(patches): 重新导出全量补丁 | 见第 4 节 | 0 |
| 6 | `2611f5e` | docs(changelog): 补 v0.2.0 条目 | 见第 5 节 | 0 |

## 2. 前置检查发现 N1 未修：修复过程

**现状核实**（开工时）：`tests/e2e/backup-restore.sh` 第 181-187 行仍是：查"全局最新一条迁移"、断言它必须是 `*_instance_leases`、否则 `exit 1`——与上一次 CI（run `46361747685`）场景 5 报告的失败完全一致，确认未修。

**根因**（指令已点明，逐项核实）：该场景靠 `DROP TABLE instance_leases` 模拟"旧版本的库"，这对"只新建一张表"的迁移是干净可逆的；但本轮新增的两个迁移（`errorKind`、`serverUrlHash`）都是 `ADD COLUMN`，SQLite 没有对应的简单撤销方式，所以不能照搬"撤掉全局最新一条"的写法。

**修复**：改为按名字精确查找 `instance_leases` 这次迁移（`LIKE '%_instance_leases'`），不再要求它是"全局最新"；只撤销这一条（`DROP TABLE` + 删它自己的记录），**不碰**它之后两条迁移的记录。

**正确性在合并前先做了隔离验证**（一次性容器，不影响任何共享环境）：

```
prisma migrate deploy   # 49 个迁移部署到全新库
sqlite3 … DROP TABLE instance_leases; DELETE FROM _prisma_migrations WHERE migration_name = '20261128120000_instance_leases';
prisma migrate deploy   # 再次部署
```
→ 只补回 `instance_leases` 这一条（"The following migration have been applied: … 20261128120000_instance_leases"），`errorKind`、`serverUrlHash` 两列原样保留，未受影响。

**为什么"保留后面两条记录不动"不会让快照文件名对不上**：读了 `env/app/premigrate-snapshot.cjs` 第 74-83 行的实现——它用 `_prisma_migrations` 里 `finished_at` 非空的记录，取**字典序最大值**（`applied.at(-1)`）作为快照文件名里的 `latest`，并不要求"已应用"集合是从头到尾连续的前缀。本次修复只删 `instance_leases` 自己的记录、不动后面两条，所以快照代码与测试脚本各自独立算出的"当前最大已应用迁移名"会是同一个值（`serverUrlHash` 那条），两边自然一致。

**最终在真实 CI 上验证通过**（第 6 节 run `46369021597`，e2e 作业场景 5）：
```
✔ 生成了迁移前快照，名称带迁移前最近一次的迁移（20261129200000_mcp_credential_url_binding）
✔ 迁移已重新应用
```
与上面的理论分析逐字吻合。

## 3. N2：两处小缺陷

1. `upstream/anything-llm/server/models/documentIndexJob.js` 第 245-246 行注释与代码不符：原文"前者的 attempts 必然是 1"不成立（同一任务可能先经历若干次瞬时失败才遇到一次永久错误，attempts 可以 >1）。改为准确表述：永久 = `errorKind` 属于 `errorClassification.js` 的 `PERMANENT_KINDS`；耗尽 = 可重试分类下 `attempts` 达到 `maxAttempts`。纯注释，未改逻辑。
2. `.gitignore` 补 `.agents/`、`AGENTS.md`：这两项是主 worktree `company_know_base` 里的未跟踪文件（开发宿主的 AI 编码助手配置），此前没有被任何规则覆盖，存在误提交风险。**未触碰 `company_know_base` 本身**，只改了本 worktree 的 `.gitignore` 规则。

## 4. 补丁收尾

```
scripts/export-patches.sh all
```
→ `281 files changed, 40343 insertions(+), 1719 deletions(-)`，写入 `patches/all.patch`（51627 行）。

```
scripts/export-patches.sh --check all
```
→ `patches/all.patch 与当前源码树一致`，**退出码 0**。

`patches/0001-user-scoped-api-keys.patch` 冻结哈希核对 `OK`，未触碰。

## 5. CHANGELOG

在 `CHANGELOG.md` 末尾按既定格式补了 6 条 `v0.2.0` 记录，覆盖 U19/U20/U24、R1、R1/R2（前端展示）、S0/S1、批准后复核（9.1）、E1；其中 3 条标 `(user-visible)`：索引失败原因分类展示（R1/R2）、工具凭证绑定地址后需重新确认（S0/S1）。批准后复核（9.1）、CI/上游漂移（U19/U20/U24）、评测子系统（E1）判断为非用户可感知（运维/开发者向或纵深防御性质），未标注。

## 6. 最终 CI

推到全新分支 `ci/integration-final`（与上一轮的 `ci/integration-a24b034` 不同名，避免 doc-only 误判），触发 run：

**Run**：[`46369021597`](https://github.com/createrW/enterprise-knowledge-assistant/actions/runs/46369021597)，`conclusion: failure`，`2026-11-30T06:48:44Z`–`07:03:28Z`（约 14.7 分钟），`headSha: 2611f5e`。

| 作业 | 结论 | 说明 |
|---|---|---|
| changes | ✓ success | 全新分支，`e2e=true` |
| lint | ✓ success | eslint、翻译校验、shell 检查全过 |
| **e2e** | **✓ success** | **主套件 146/146；restart-recovery.sh、lease-conflict.sh、backup-restore.sh（含修复后的场景 5）全部通过，详见下方** |
| unit | ✗ failure | `2 failed, 5 skipped, 3390 passed, 3397 total`——`mcpServers.test.js`、`effectiveModel.test.js` 两项，与此前两轮 CI（本地 arm64 + 上一次 ubuntu-latest）逐字一致，**第三次独立确认为基线既有**，如实记录，未碰断言 |
| patches | ✗ failure | **与预期"应该全绿"不同，如实记录这个落差**：`scripts/ci/patches.sh` 的检查 1-3（冻结补丁哈希、冻结补丁可应用、all.patch 与源码树一致）**全部通过**，真正导致这个作业标红的是检查 4——它把 `all.patch` 应用到纯净上游副本后**又完整跑一遍 jest**，而这一遍同样会跑到 `mcpServers.test.js`、`effectiveModel.test.js` 这两项基线既有失败（日志里的失败列表与 unit 作业逐字相同）。也就是说 patches 作业标红的根因和 unit 是同一件事，不是补丁本身有新问题 |

### e2e 作业内三个脚本（逐项关键日志）

- **主套件**：`tests 146 / pass 146 / fail 0`。
- **restart-recovery.sh**：`重启恢复通过：任务在重启后完成，chunk 数与对照一致且无重复`；collector 被杀后由重启策略拉起并重新就绪。
- **lease-conflict.sh**：`租约冲突测试：全部通过`（含场景 2 的实例 ID、接管日志、等待时长三项）。
- **backup-restore.sh**：场景 1–4 全部通过（`恢复退出码 0`，两处）；**场景 5（N1 修复的直接验证）**：
  ```
  5. 有待执行的迁移时启动：先生成迁移前快照
    ✔ 生成了迁移前快照，名称带迁移前最近一次的迁移（20261129200000_mcp_credential_url_binding）
    ✔ 迁移已重新应用
  ```
  不再出现上一轮的"最近一次迁移不是 instance_leases"错误，N1 修复在真实 CI 上验证通过。

分支 `ci/integration-final` 与上一轮的 `ci/integration-a24b034` 均按要求保留，未删除。

## 7. 未关闭事项

- **`unit`/`patches` 两个作业无法在不修复 `mcpServers.test.js`、`effectiveModel.test.js` 这两项基线既有失败的前提下转绿**——这两项已经连续三次在三种不同环境（本地 arm64/Colima、两次独立的 ubuntu-latest CI）复现相同结果，确认与本轮任何角色的改动无关，但它们的存在意味着"patches 作业全绿"这个目标在不修复基线既有问题之前无法达成。是否安排专门修复这两项、由谁修，留给 review 窗口决定；本次严格按"不得为变绿放宽断言"的要求，未做任何调整。
- 本次未推送到 `main`、未合并进任何角色分支、未删除任何分支、未触碰 `company_know_base` 主 worktree。
- `docs/handoffs/91-integration-final.md`（本文件）与此前的 `90-integration.md` 一样未另行要求签收，按惯例保留在本 worktree 供 review 查阅。

**本角色不自行标记本轮集成为"通过"**，最终 SHA `2611f5ece464a8c48cf06f359e6f14ff52a94ae2` 连同本报告、两次 CI 运行（`46361747685`、`46369021597`）交由 review 窗口做最终裁定。
