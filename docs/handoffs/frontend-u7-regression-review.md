# 前端状态复核与回归加固（无编号任务单）

- 角色：前端实现者（worktree `codex-ckb-frontend`，分支 `codex/ckb-frontend`）
- 基线 SHA：`63b1f80`（与 `.handoff/HANDOFF.md` 记录的统一基线一致，核对时 `git status --short` 干净，仅 `.handoff` 符号链接与 `.omo/` 为未跟踪项，均属预期）
- 实现提交 SHA：**`6240e07d3b561371a07394d359a0b26e81e1023d`**（`codex/ckb-frontend` 分支，固定 SHA，已提交未推送；`git merge-base --is-ancestor 63b1f80 6240e07` 为真，确认是基线之上的单一提交，未变基/未改写历史）
- 命名说明：`.handoff/HANDOFF.md` 第 2 节没有给前端角色开出带编号的任务单（"Frontend（`feat-frontend`）：本轮保持冻结，不要改动"），所以本报告不使用 `<任务编号>` 前缀，改用描述性文件名，避免让集成负责人误以为存在一个正式的 "F1" 任务单。

## 0. 背景：本回合收到的任务指令与 HANDOFF.md 的冲突

本次会话收到的角色指令是：

> 你是前端实现者，只修改 `upstream/anything-llm/frontend/` 及明确分配的浏览器测试。先核对 lead 提供的稳定 API/工具状态机契约；实现审批回执、执行中、结果未知、失败/重试和失权流程，避免把"已点击批准"显示成"操作成功"。验证重复提交、慢请求、切换工作区、卸载、断线/重连、403/429/503、键盘焦点。

核对 `.handoff/HANDOFF.md` 后发现两点需要先说明：

1. **本轮（S1/R1/P1/E1）HANDOFF.md 明确冻结前端**：第 2 节"Frontend（`feat-frontend`）：本轮保持冻结，不要改动"列出 5 个文件（`ToolCallLogs/index.jsx`、`ToolCallStatus/index.jsx`、`utils/chat/agent.js`、`locales/{en,zh,zh_TW}/common.js`、`UserMenu/AccountModal/index.jsx`），解冻条件是任务 S1（`credential_undecryptable`）与任务 R1（错误分类字段）合入并经集成负责人验证后，由其追加新的前端任务单。**在本文件中，我没有发现针对本轮的、带编号的前端任务单**——只有这条冻结说明。
2. **指令描述的功能（审批回执、执行中、结果未知、失败/重试、失权，以及"避免把已点击批准显示成操作成功"）与 `docs/plans/2026-11-27-002-feat-production-readiness-plan.md` 的 "U7. 前端健壮性整改" 完全对应**，而 U7 **已经实现并且是当前 HEAD 的祖先提交**：
   - `25b785f fix(frontend): 失败、断线与并发操作下显示真实状态（U7）`
   - `9da3c8e test(agents): 补上审批回执的回归测试（U7 跟进）`
   - `git merge-base --is-ancestor 25b785f HEAD` 与同样对 `9da3c8e` 的检查均返回"是"（已核实，两次检查退出码均为 0）。

也就是说，指令字面描述的"要实现的功能"其实已经交付；真正需要我做判断的是**现状是否还有缺口**，以及**修复缺口是否会撞到 HANDOFF.md 的冻结边界**。这是本报告的主体内容。

## 1. 现状核实方法

- `git log --oneline --all | grep -i U7` 与 `git show --stat <sha>` 定位并读取了 U7 本体与跟进提交的完整 diff 与提交说明。
- 用 `explore` 子代理（后台任务 `bg_1545e6cc`，只读）定位确认卡组件 `ToolApprovalRequest/index.jsx`、其状态管理与现有测试覆盖，随后我自己逐行读取了该组件全文（372 行）、`useInFlightGuard.js`（24 行）、一个现有调用示例 `ApiKeyRow/index.jsx`，核对子代理结论与源码一致。
- 查了 `docs/plans/2026-11-27-002-feat-production-readiness-plan.md`（U7 原文第 887–924 行、附录 A 第 1838、1904–1912 行、KTD28 第 291 行）、`docs/validation/ui/README.md`（U7 截图核对第 102–119 行）、`docs/contributions.md`、`CHANGELOG.md`，确认文档侧没有与前端 U7 同名冲突以外的新信息。

## 2. 现状结论（指令四个要求逐项核对）

| 指令要求 | 现状 | 证据 |
|---|---|---|
| 审批回执（不把"已点击批准"显示成"操作成功"） | **已满足**。点击后卡片显示"已发送，等待服务端确认…"，只有收到服务端 `toolApprovalAck` 且 `approved:true` 后才显示"已批准本次工具调用"；执行结果单独在 `ToolCallStatus` 卡上显示，两者不混淆 | `ToolApprovalRequest/index.jsx:206-217`（送达状态文案）、`:359-364`（结果文案）、`agent.js:172-185`（ack 写入）|
| 执行中 | **已满足**。`ToolCallStatus` 的 `STATUS_STYLES` 含 `running`，带转圈图标 | `ToolCallStatus/index.jsx:19-23` |
| 结果未知（含失权/断线） | **已满足（断线场景）**。socket 关闭时，未结束的工具卡与未收到回执的审批卡都收敛为"连接中断，结果未知" | `agent.js:136-147`（`settleOnDisconnect`）、`ChatContainer/index.jsx:421-435`（close 监听器调用它） |
| 失败/重试 | **已满足**。发送失败/连接已断开时提示并保持按钮禁用；索引任务另有独立的失败/重试机制（不在本次指令范围内，U7 已覆盖） | `ToolApprovalRequest/index.jsx:196-205`（`sendState==="failed"` 分支） |

**到此为止，指令字面要求没有缺口**。

## 3. 复核中发现的两个真实缺口（超出指令字面要求，但与"验证重复提交/慢请求…"的测试清单直接相关）

### 3.1 回执超时兜底缺失（"慢请求"场景的真实缺口，未修复）

`useTimeoutProgress` 的倒计时在 `active: !settled` 时才走，而 `sendState` 一旦变成 `"sent"`，`settled` 立刻为真，倒计时随之停止（`index.jsx:62-66`，改动前后行号不变）。也就是说：**如果 socket 保持连接，但服务端迟迟不发 `toolApprovalAck`，卡片会永久停在"已发送，等待服务端确认…"，没有任何兜底**。这正对应指令里的"慢请求"场景，也是"结果未知"状态机里唯一没有覆盖的分支（断线有覆盖，连接正常但服务端卡住没有覆盖）。

**没有修复的原因**：补一条超时提示需要新的 i18n 文案（例如"长时间未收到服务端确认"），而 `locales/{en,zh,zh_TW}/common.js` 在 HANDOFF.md 的冻结清单里，本轮"不要修改上面列出的任何文件"。这条规则是逐字写的，没有"仅当改动与 S1/R1 无关时可以豁免"这类例外，我没有把它解读为可以自行豁免的边界。

**建议**：作为下一个前端任务单的一部分（集成负责人在 S1/R1 合入后追加时），一并把这条补上：`sent` 状态下再起一个独立的、比 `timeoutMs` 更长的本地兜底计时器（例如 30–60 秒），到期后提示"长时间未收到确认，请查看调用记录"并给出 `tool_calls.card.view_logs` 式的入口，具体文案与现有 `connection_lost` 分支保持同一基调。

### 3.2 重复提交防护与项目既定模式不一致（已修复，见第 4 节）

`handleResponse` 原先只靠渲染期状态 `if (settled) return` 防重复，而 `settled` 是 React state，下一次渲染才更新。`useInFlightGuard.js` 自己的文档注释明确写着这个限制（"React 状态要等下一次渲染才更新，挡不住同一时刻的第二次触发"），这正是该 hook 存在的原因，且计划 002 附录 A 的 `frontend-10`（"重复提交守卫不一致"，同属 U7）明确要求"所有提交入口统一经过在途守卫"。但 `AccountModal`、`ApiKeyRow`、`NewApiKeyModal`、`AssignOwnerModal` 四处已经接入这个 hook，**唯独审批确认卡这个提交入口没有接入**——这是指令里"验证重复提交"能够发现的、真实存在的不一致，不是我自己猜的場景。

## 4. 本次修复：把 `useInFlightGuard` 接入审批确认卡

**改动文件**（唯一改动，未触碰冻结清单中的任何文件）：
`upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/ToolApprovalRequest/index.jsx`

**改动内容**：
1. 引入 `useInFlightGuard`（已存在的 hook，未改动其实现）。
2. `settled` 计算增加 `|| responding`。
3. `handleResponse` 的函数体整体包进 `respond(async () => { ... })`，内部逻辑**原样保留**（包括原有的 `if (settled) return` 二次检查，双重防护：外层 `respond` 的 `busy` ref 挡同一时刻的二次触发，内层 `settled` 检查挡 ack/超时/断线等外部状态已经改变但渲染尚未反映的情形）。

**为什么这是安全、最小的改动**：
- 不新增任何状态值/文案/i18n key，不touch 冻结文件。
- 完全复用项目里已经被同一轮（U7/frontend-10）引入、并在 4 个其他提交入口验证过的模式（`ApiKeyRow/index.jsx:48-61` 等），不是我自创的机制。
- `handleResponse` 原本是同步函数（`websocket.send` 是同步调用），包进 `respond` 的 `async () => {}` 后，函数体仍在同一个事件循环内同步执行完，行为等价；唯一新增的是调用入口处的 `busy.current` 前置检查。

## 5. 验证

由于 HANDOFF.md 的环境表（第 0.3 节）只给 security/reliability/platform/eval/integrate 五个角色分配了专属 Colima profile，没有给 frontend 分配；且本仓库没有本机 `node_modules`（`upstream/anything-llm/frontend/node_modules` 在主机上确认为空），无法在容器外验证。为了不触碰其他角色的 `ckb` profile（挂载的是 `company_know_base` 而非本 worktree，HANDOFF.md 0.3 节明确警告过这个陷阱），我按其他角色同样的约定新建了专属 profile `ckb-frontend`，用完立即 `vm-down`：

```bash
export CKB_COLIMA_PROFILE=ckb-frontend CKB_VM_CPUS=2 CKB_VM_MEMORY=2
env/bin/vm-up
env/bin/dx bash -lc 'sed -n "80,100p" /workspace/.../ToolApprovalRequest/index.jsx'   # 核对挂载的是本 worktree 的改动后文件，确认一致
```

说明：这个 worktree 是 `git worktree`，`.git` 是指向 `company_know_base/.git/worktrees/codex-ckb-frontend` 的重定向文件；`env/bin/_ckb_env.sh` 只挂载 `$CKB_REPO_DIR`（本 worktree），不挂载主仓库目录，所以容器内 `git -C /workspace log` 会报 `fatal: not a git repository`。这是环境脚本在 git-worktree 场景下的已知限制（不在我的改动范围 `env/` 之内，仅记录供集成负责人参考，不排除其他角色若同样是 worktree 会遇到同样问题）。我改用直接比对文件内容的方式确认挂载正确。

验证命令与结果：

| 命令 | 退出码 | 说明 |
|---|---|---|
| `yarn install --frozen-lockfile`（frontend） | 0 | 安装依赖，43.6s |
| `npx eslint src/components/.../ToolApprovalRequest/index.jsx`（不加 `--fix`，避免影响其他文件） | **0** | 改动文件无 lint 问题 |
| `yarn build`（CPUS=2/MEM=2） | 134（SIGABRT，JS heap OOM，6221 模块转换后内存耗尽） | **非代码问题**：2GiB 内存不足以跑这个前端的生产构建；把 profile 内存调到 4GiB 后重试 |
| `yarn build`（CPUS=2/MEM=4） | **0** | `✓ built in 59.72s`，`Done in 60.33s`，产物正常写出（含体积告警，属于既有问题，与本次改动无关） |
| `env/bin/vm-down` | — | 验证完立即停止，profile 恢复为 `Stopped`，不占用常驻资源 |

清理：生产构建第一次 OOM 时在 `upstream/anything-llm/frontend/` 下留了一个 1.1GB 的 `core` 文件（Node 进程被 SIGABRT 杀死产生），已删除，不在最终 `git status` 中。

**未运行**：`tests/e2e/61-mcp-approval-audit.test.mjs`、`90-acceptance-matrix.test.mjs`。原因：这两个文件全部是协议层（原始 WebSocket/HTTP 客户端）断言，不渲染 React 组件，无法覆盖这次改动的内容（同步重入防护属于 UI 层行为）；要跑通它们需要 `env/bin/app-up` 起完整应用栈，这是明显更重的资源投入，而对验证这次改动没有增量价值。这是我的主动判断，不是漏做，如果集成负责人认为仍需要跑一遍协议回归，我可以继续执行。

**未验证**：
1. 没有在真实浏览器里做"同一事件循环内两次 `click()`"的实测（之前 explore 子代理的推断，以及我的 `useInFlightGuard` 接入，都是代码阅读层面的推理，不是运行时实测）。
2. 没有验证服务端对同一 `requestId` 的重复 `toolApprovalResponse` 是否幂等——这超出前端范围，但我的角色说明里写了"前端隐藏或禁用不能替代后端权限和幂等"，所以在这里明确记录：**这次的前端修复只是让重复提交在正常路径下几乎不会发生，不能替代服务端的幂等保证；服务端是否已经做到幂等，我没有读过 `toolApprovalResponse` 的服务端处理代码，不在本次范围内确认**。
3. 没有做 docs/validation/ui 风格的浏览器截图核对（U7 自己的验证方式），因为没有分配应用栈 profile，起整套应用栈的成本超出这次最小修复的范围；如果需要这类证据，需要先决定是否为 frontend 角色分配常规应用栈验证的资源配额。
4. "切换工作区""卸载""403/429/503""键盘焦点"几类场景：代码审查层面没有发现这次改动引入新风险（`useInFlightGuard` 的 `busy` 是组件内部 `useRef`，组件卸载时随组件一起销毁，不会跨组件实例残留；也不影响现有的 `rejectRef` 挂载聚焦逻辑），但没有逐项做运行时验证。这些场景在 U7 原始范围里已经涉及（索引面板轮询卸载保护、工具凭证网关错误 503 文案等），本次改动没有改到那些代码路径。

## 6. 对 eval / trace / deploy / security 的影响

- **eval**：无影响，未改动任何服务端行为、API 响应形状或评测相关代码。
- **trace**：无影响，未改动任何日志、指标或追踪埋点。
- **deploy**：无数据库迁移、无依赖变更、无环境变量变更；产物是前端静态构建，构建验证通过（见第 5 节）。
- **security**：改动是纯客户端的重入防护，不涉及任何授权判定。按角色说明的"前端隐藏或禁用不能替代后端权限和幂等"，**这次改动不能也不应被当作服务端幂等保证的替代**——这一点在第 5 节"未验证"中已明确标注，留给后端/集成负责人确认 `toolApprovalResponse` 的服务端处理是否已对重复 `requestId` 做幂等处理。

## 7. 交付状态与遗留问题

**已提交**：收到"做完后提交出固定 SHA"的指示后，已将第 4 节的 `useInFlightGuard` 接入修复提交到 `codex/ckb-frontend` 分支，提交 SHA `6240e07d3b561371a07394d359a0b26e81e1023d`（**未 push**，符合 HANDOFF.md"不要 push、不要合并到其他分支"的约束）。这答复了上一版报告里的问题 1。

同一轮回复提到"platform 推送真跑 CI"、"integrate 仲裁两个迁移号段并对齐已过时的任务卡"——这两项分别属于 platform 与 integrate 各自的 worktree，不在 `codex-ckb-frontend` 的文件范围内，本报告不代为处理，也没有修改任何共享任务表或他人 worktree。

**仍然需要你决定（问题 2、3 这次没有被提及，按未授权处理，没有擅自推进）**：
1. 第 3.1 节"回执超时兜底"这个真实缺口，是否同意我在拿到一次性豁免后顺带把 `locales/{en,zh,zh_TW}/common.js` 加三行新 key（与 S1/R1 即将新增的状态完全无关）修掉，还是严格留给集成负责人在解冻后统一处理？
2. 前端目前没有任何自动化测试框架（`docs/plans/...002...md` 的 KTD28 是项目既定决策："不为本计划引入前端测试框架"）。指令里"验证重复提交、慢请求、切换工作区、卸载、断线/重连、403/429/503、键盘焦点"这几类场景，现状只能靠运行中的应用 + 浏览器手工核对（即 U7 自己的 `docs/validation/ui/u7-*.png` 方式）来验证，而不是写自动化测试。如果要我按这种方式逐项核对并截图，需要先决定是否给 frontend 角色分配一个常规的应用栈验证 profile（类似其他角色的 `ckb-<role>`），因为 `env/bin/app-up` 起完整应用栈比我这次只起 devbox 容器重得多。
