---
title: T4 — 落地后文档收尾（CHANGELOG 补漏、HANDOFF.md v4）
role: integrate（codex-ckb-integrate）
worktree: /Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-integrate
branch: docs/post-landing-followups
baseline: 687cc16
date: 2026-11-30
status: 已完成，未提交到 codex/ckb-integrate、未 push
---

# T4 — 落地后文档收尾

## Ask

基线 `687cc16`（本角色就在这里）。任务 A：CHANGELOG.md 漏了前端提交 `6240e07`（审批确认卡接入统一在途守卫）这条用户可感知变更，按既定格式补上并标 `(user-visible)`，顺带复核其余 6 条措辞。任务 B：更新 `.handoff/HANDOFF.md`（该文件被 `.gitignore:56` 忽略，不进入仓库）——frontend 报告 `bcecbb7` 指出它读到的 HANDOFF 仍是 v3、仍写着"维持冻结"，但 frontend 实际已解冻、已合入 `687cc16`，其他窗口读到会得出过时结论；更新到 v4，至少反映本轮集成已落地、frontend 已解冻并合入、S1/R1 原任务卡与实际交付物的对应关系、以及当前在跑的 T1/T2/T3。

## 做了什么

### 开工第一步

```
git switch -c docs/post-landing-followups 687cc16
```
退出码 0，当前 HEAD 确认是 `687cc16`。

### 任务 A：CHANGELOG.md

1. 核实 `6240e07` 的实际内容（`git show 6240e07`）：`ToolApprovalRequest`（MCP 工具写操作的审批确认卡）接入项目已有的 `useInFlightGuard`，批准/拒绝按钮原来只靠渲染期 `settled` 状态防重复提交，挡不住同一事件循环内的第二次触发；改动后点一下即同步生效地禁用。commit message 本身已说明这是 U7/frontend-10 当初的遗漏补齐。确认这确实是用户可感知的行为变化（防止意外的重复审批/拒绝提交），本轮 6 条 v0.2.0 条目里确实没有对应记录。
2. 按文件头部既定格式（`- v版本号 YYYY-MM-DD HH:MM:SS 作者: 摘要 (user-visible)`）在现有 6 条之后补了第 7 条，标 `(user-visible)`。
3. **复核其余 6 条，发现并订正一处编号错误**："索引失败按瞬时与永久分类……"那一条原来标注 `(R1/R2)`，但 `R1`（工作区查找误判）已经是前一行单独的条目，这一条内容（4xx 配置错误分类 + 前端按 errorKind 展示）实际只对应 `R2`；重复标 R1 会让人误以为还有第二处改动对应 R1。改为只标 `(R2)`。
4. 复核其余条目的事实性表述：U19/U20/U24 那条写"每周跟踪上游新提交"，核对 `.github/workflows/upstream-drift.yml` 的 `cron: "0 3 * * 1"`（每周一 03:00 UTC），确认"每周"准确。其余条目（R1 独立成行的那条、S0/S1、9.1、E1）与我在 90/91 两份集成报告里逐项核实过的实现内容对照，未发现新的措辞问题。

### 任务 B：`.handoff/HANDOFF.md`

更新前先确认了该文件的真实状态与被 `.gitignore` 排除的事实（`sed -n '54,58p' .gitignore` 确认第 56 行就是 `.handoff` 这条规则），确认**不会、也不应该**把它加进任何 commit。

更新内容（v3 → v4）：

1. 版本头：`version: 4`，更新 `last_updated`，`read_only_for` 补上新出现的 `codex-ckb-frontend`、`docs-openapi-errorkind` 两个 worktree。
2. 新增 **0.6 节"本轮集成已落地"**：写明最终候选是 `687cc16`、按什么顺序合入了哪些提交，并给出一张**"S1/R1 原任务卡 vs 实际交付物"对照表**——明确标出 `S2`（工具凭证认证加密升级，AES-256-CBC→AES-256-GCM）**从未有任何角色做过**，不要和已完成的 `S0`（地址指纹绑定）、`S1`（发现/执行一致性）搞混；`R2`（索引错误分类）已经和 `R1`（工作区查找误判）在同一个提交里一起交付，不是两件分别独立、都没做完的事。
3. 新增 **0.7 节"当前在跑的任务（T1–T4）"**：开工前先去查了现有 worktree 列表（`git worktree list`）和各自的未提交改动，发现了：
   - `codex-ckb-reliability` 已切到分支 `fix/baseline-test-failures`，未提交改动只碰 `mcpServers.test.js`、`effectiveModel.test.js` 两个测试文件（各纯新增 57/61 行）——读了 diff 内容，确认做法是把这两个测试原来"整体 mock 掉 prisma"或"没设 STORAGE_DIR"的不完整夹具，换成真实迁移过的临时 SQLite 库（与 `instanceLease.test.js` 等既有测试同一手法），这正是我在 90/91 两份报告里反复确认的"基线既有失败"的根本修复，判定为 **T1**。
   - `codex-ckb-security` 已切到分支 `fix/n3-credential-unavailable`，未提交改动碰 `mcpCredentials.js` 端点与其测试。我**没有深入读这份 diff 的业务细节**（只看了 `diff --stat`），因为它不是本次任务 A/B 的范围，HANDOFF.md 里如实标注"细节以该角色自己的交付报告为准"，判定为 **T2**，没有编造它具体修了什么。
   - 新 worktree `docs-openapi-errorkind`（分支 `docs/openapi-errorkind`）已有 `docs/handoffs/T3-openapi-errorkind.md`，直接确认了编号就是 **T3**：给 `openapi.json` 的 `GET /v1/workspace/{slug}/index-jobs` 补 `errorKind` 字段的文档说明，已完成改动与验证但未提交；读了该报告，摘了其中"可能被自动生成脚本覆盖"的风险提示一并写进 HANDOFF。
   - 本任务本身是 **T4**。
   四项的 worktree/分支/状态整理成一张表，并说明"T1/T2/T3 都还没提交、还没各自的最终报告（T3 已有报告但代码未提交），我还没有把它们合并进 `codex/ckb-integrate`"，避免任何人误以为这些已经落地。
4. 改写 **第 2 节的 Frontend 小节**：删掉"维持冻结、解冻条件不变"的过时内容，改为列出 `6240e07`、`a6225dc` 两个已合入的提交及其交付报告路径，并解释 `bcecbb7` 报告第 6 节里"仍是 v3、维持冻结"的说法是因为那份报告写成的时间点读到的 HANDOFF 确实还是 v3，**不代表 frontend 自己的工作没有解冻或没有合入**——这正是 lead 这次要求澄清的点。
5. 改写 **第 4 节"合并与集成流程"末尾的阻断项说明**：从 v3 的"S0 未关闭"更正为"T1 未合入前，CI 的 unit/patches 两个作业转不了绿"，与第 0.6/0.7 节的现状一致。
6. 在 **第 5 节变更记录**补了 v3（之前漏记的一次，仅作历史补全）与本次 v4 的条目。
7. 其余章节（第 1 节共享契约表、S0/S2/P1/E1 的任务卡正文、第 3 节"新发现登记"）**原样保留未动**——S2、`system.js:216`、`Document.get()` 吞异常这几项确实仍是待办，不属于本次更新范围，没有动它们。

## 验证

| 项 | 方法 | 结果 |
|---|---|---|
| CHANGELOG 新增条目格式 | 与文件头部 3 处格式说明逐项比对（`- v版本号 日期 时间 作者: 摘要 (user-visible)`） | 一致 |
| `6240e07` 的改动内容 | `git show 6240e07 --stat` + 读 diff 正文 | 确认只改 `ToolApprovalRequest/index.jsx` 一个文件，引入 `useInFlightGuard`，与 CHANGELOG 新条目描述一致 |
| "每周"措辞 | `grep cron .github/workflows/upstream-drift.yml` | `0 3 * * 1`，每周一，准确 |
| HANDOFF.md 未被误加入 git | `git check-ignore`/`.gitignore` 第 56 行核对；全程未对 `.handoff/` 执行任何 `git add` | `git status --short` 确认工作区里没有出现 `.handoff` 相关的待提交项 |
| T1/T2/T3 的身份 | 直接读取对应 worktree 的 `git worktree list`、`git diff --stat`、`docs/handoffs/` 目录 | T1/T2 的具体修复内容以读 diff 为准（T2 只读了文件清单，未深入其业务逻辑）；T3 直接读了对方写好的报告全文 |
| `company_know_base` 未被触碰 | `git -C company_know_base status --short` | 干净，仅在之前的轮次里被动快进到 `687cc16`，本次没有对它做任何操作 |

## 未验证 / 未决项

- T2（`fix/n3-credential-unavailable`）的具体业务逻辑未深入核实，HANDOFF.md 里如实标注"细节以该角色自己的交付报告为准"，没有替它下结论。
- 未验证 T1 的测试修复在真实 CI 上是否真的能让 `unit`/`patches` 转绿——T1 尚未提交，这属于下一轮集成（T1+T2+T3 一起合并）的验证范围，不在本次 T4 任务内。
- HANDOFF.md 是工作区文件、不进 git 历史，所以"版本号"只对**当前能看到这份文件内容的人**有意义；如果将来有人从一个很旧的工作区快照里读到更旧的版本，本文件无法追溯提醒——这是该文件设计本身的已知限制（第 0 节已有一句话提示"以当前路径下的实际内容为准"），不是本次新增的问题。

## eval / trace / deploy / security 影响

无。本次只改了一份文档（CHANGELOG.md）和一份不进 git 历史的协调文件（HANDOFF.md），没有触碰任何运行时代码、测试、依赖、迁移或部署配置。

## 迁移 / 回滚影响

无。CHANGELOG.md 的改动可以用 `git revert` 或手工删除新增的那两行/改回原标签；HANDOFF.md 本就不受版本控制，直接编辑覆盖即可，不存在"回滚"的概念。

## 范围确认

- 未 push、未合并到 `codex/ckb-integrate` 或任何其他分支。
- 未碰 `company_know_base` 主 worktree。
- 未提交 `.handoff/HANDOFF.md`（也不可能提交，`.gitignore:56` 已排除）。
- 当前分支 `docs/post-landing-followups` 在 `687cc16` 之上只有 1 个新提交 `98e2e1d`（任务 A 的"补一条 + 订正一条"合并成一次提交；`git log --oneline 687cc16..HEAD` 核对过，不是 2 个）。`docs/handoffs/T4-post-landing-docs.md`（本文件）与 `.handoff/HANDOFF.md` 的更新均未提交——前者按惯例随本次交付留在工作区，后者因 `.gitignore:56` 本就不受版本控制。
