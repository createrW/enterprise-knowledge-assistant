# T5（frontend）：账户设置页工具凭证列表补上"配置不可用"状态

| 项 | 内容 |
|---|---|
| 任务 | T5：对接 T2（N3）新增的 `unavailable` 字段，账户设置页不再把一个调用必被拒绝的服务显示成绿色"已配置"；顺带完成 T2 第 1.4 节第 5 条标注的 9.6 前端文案同步 |
| 角色 / 工作树 / 分支 | 前端实现者 · `/Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-frontend` · `feat/account-modal-unavailable`（从基线新建，指令要求不再用 `codex/ckb-frontend`——它已合入主干） |
| 基线 | `687cc1645ad6c423f5e37f86f74a5bb4770e164f` |
| 依赖 | T2（security）的 N3 字段：提交 `1364ad42d6d1c79af7f2b7823363f5f04ee91b70`（在分支 `fix/n3-credential-unavailable`，不在本分支祖先链里，只读核对，未合并） |
| 实现提交 | 见本报告末尾"交付状态" |

## 0. 依据核实（指令要求不要凭转述写死）

- `git switch -c feat/account-modal-unavailable 687cc16`：按指令在新基线上开出新分支，没有继续用 `codex/ckb-frontend`。
- `git merge-base --is-ancestor bcecbb7 687cc16` 为真，确认上一轮前端交付（`6240e07`/`5b58585`/`a6225dc`/`bcecbb7`）确实已合入。
- `docs/handoffs/T2-n3-unavailable-and-9.6.md` 不在 `687cc16` 树里，但在 `482df60`（分支 `fix/n3-credential-unavailable`）可读到；`git merge-base --is-ancestor 687cc16 482df60` 为真，即 `687cc16` 是 T2 分支的祖先——T2 在同一基线之上独立往前走了一段，和我这次"从 687cc16 新开分支"的指令一致，两条分支将来由 integrate 合并，我没有把 T2 分支合进本分支。
- 用 `git show 482df60:upstream/anything-llm/server/endpoints/mcpCredentials.js` 读了 `GET /mcp-credentials` 的实际实现：确认字段名就是 `unavailable`（布尔，`unavailable: unavailable.has(status.serverName)`，第 22-54 行一带），语义与 T2 报告第 1.1/1.3 节描述完全一致：`toolPolicy(name)` 抛异常时把该服务名计入一个 `Set`，响应里对每一项补 `unavailable`；`unavailable` 为真时 `needsReconfirm` 恒为 `false`（没有可比较的地址与时间）。
- 核对 `frontend/src/components/UserMenu/AccountModal/index.jsx`（本分支与上一轮分支之间该文件零改动，`git diff 5b58585 687cc16 -- <path>` 输出为空，确认沿用的是我已读过的版本，没有被其他角色动过）。
- 9.6 文案：核对 `locales/{zh,en,zh_TW}/common.js` 里 `tool_calls.card.credential_needs_reconfirm` 的现状，确认确实都带着"地址已变更/address changed/位址已變更"这句话，与 T2 报告 1.4 节第 5 条描述的行号（zh:378-379、en:401-402、zh_TW:2180-2181）一致（本次实际位置因前序改动略有偏移，但内容逐字一致）。

## 1. 实现

### 1.1 `AccountModal/index.jsx`（约 455 行起，`ToolCredentials` 组件）

- `servers.map(({ serverName, configured, needsReconfirm }) =>` 改为解构出 `unavailable`。
- 徽标颜色判断加入 `&& !unavailable`：`unavailable` 时不再可能显示绿色。
- 文案优先级改为 `unavailable → needsReconfirm → configured → not_configured`，复用已存在的 `tool_credentials.unavailable`（未新建 key，按指令要求）。
- 行内加了一条注释说明这个优先级的安全含义（此时调用必被 `mcp_config_unavailable` 拒绝，不能显示成已配置），避免以后有人无意中调整顺序又引入同一个问题。
- "设置/替换"按钮新增 `disabled={unavailable}`（T2 报告：此刻保存会失败）；"删除"按钮保持原样不动（T2 报告：删除不读配置，仍然可用）。
- 改动后 `servers.map(...)` 这一行超出 prettier 的行宽，触发了该文件 `.map()` 回调整体重新缩进（纯格式化，无逻辑变化）——已用 `npx eslint --fix` 只对这一个文件处理，没有跑全目录 `--fix`，读过 diff 确认只有缩进变化。

### 1.2 `models/mcpCredentials.js`

- `list()` 的 JSDoc 返回类型加 `unavailable: boolean`，并注明这个字段与同一文件里 `writeResult()`（PUT/DELETE 失败时前端自造的 `unavailable: true`）是两个不同来源的同名字段，不要混用——这是 T2 报告 1.5 节明确提醒的点，写进了注释里，不是我自己加的判断。
- 没有改 `writeResult`/`set`/`remove`：T2 报告确认这部分已经在用 `unavailable`，属于既有行为，不在这次范围内。

### 1.3 9.6：三语言 `tool_calls.card.credential_needs_reconfirm` 去掉"地址已变更"

按 T2 报告建议文案替换（服务端 `toolCall.js` 对应的提示语已经去掉了这句话，这次是让账户相关的前端文案跟上，保持两处口径一致）：

| 语言 | 改前 | 改后 |
|---|---|---|
| zh | "{{server}} 的地址已变更，请重新保存你的凭证以确认，然后重试。" | "请重新保存你的 {{server}} 凭证以确认，然后重试。" |
| en | "The address of {{server}} changed. Save your credential again to confirm it, then retry." | "Save your {{server}} credential again to confirm it, then retry." |
| zh_TW | "{{server}} 的位址已變更，請重新儲存你的憑證以確認，然後重試。" | "請重新儲存你的 {{server}} 憑證以確認，然後重試。" |

`tool_credentials.needs_reconfirm`（账户设置页徽标文案"需要重新确认"）本来就没写原因，未改动。

## 2. 没有做 / 判断理由

- **没有新建 `tool_credentials.unavailable` 的徽标专用 key**：T2 报告指出 en 现有文案是为"Save failed: {{error}}"写的小写从句，当徽标显示会略显生硬；但本次指令明确写"可以直接复用，不要新建 key"，已照办。这是你的决定，不是我自己验证后推翻的。
- **"删除"按钮未禁用**：T2 报告原文确认删除不读取 MCP 配置，`unavailable` 不影响这个操作。
- **没有改 `ToolCallStatus`/`ToolCallLogs` 或 `tool_calls.status`/`STATUSES` 清单**：这次的 `unavailable` 是账户设置页专属的列表字段，和工具调用时的 `denied`/`credential_missing` 状态机是两个独立的信号来源（T2 报告 1.5 节），没有牵涉需要同步改动的状态清单。

## 3. 验证

环境：复用已建立的专属 profile `ckb-frontend`（CPUS=2/MEM=4），只起 devbox 容器，验证完立即 `vm-down`。

| 命令 | 退出码 | 说明 |
|---|---|---|
| `node --check` 改动的 3 个 locale 文件 | 全部通过 | |
| `npx eslint src/components/UserMenu/AccountModal/index.jsx src/models/mcpCredentials.js src/locales/{en,zh,zh_TW}/common.js`（不加 `--fix`，第一次） | 1（95 条 prettier 规则：`.map()` 回调因新增字段导致首行超宽，整体缩进需要调整） | 定位为纯格式问题，不是逻辑错误 |
| `npx eslint --fix src/components/UserMenu/AccountModal/index.jsx`（只对这一个文件） | 0 | 之后读 diff 确认只有缩进变化 |
| 同一条 eslint 命令（不加 `--fix`，第二次） | **0** | |
| `yarn translations:verify`（根目录脚本，`upstream/anything-llm/package.json`） | **0** | "All translation files located match the schema defined by the English file!" |
| `yarn build`（frontend） | **0** | `✓ built in 22.82s` |

验证完成后确认 `upstream/anything-llm/frontend/core`（此前踩过的 OOM core dump 问题）无残留；`colima list` 确认 `ckb-frontend` 已停止。

**未验证项**：

- 没有起完整应用栈，没有在浏览器里实际看过这个徽标的渲染效果（T2 报告自己在 7 节里也写了"前端没有在浏览器里看过 `unavailable` 的渲染"，这次同样没有补上这一环——没有分配应用栈 profile，起栈成本超出这次改动范围）。
- 没有验证"设置/替换"按钮在 `unavailable` 为真时被禁用后，用户体验上是否需要额外的提示文字说明"为什么不能点"（T2 报告把这个留给前端判断，这次选择了和现有 `busy` 禁用态一致的处理方式——仅置灰，不加 tooltip，没有引入新的交互模式）。
- `fix/n3-credential-unavailable` 分支（T2 的实现）尚未与本分支合并，本次改动没有在"T2+T5 都生效"的完整环境里跑过端到端验证；这是 integrate 后续合并时的工作，不在本次前端范围内。

## 4. 对 eval / trace / deploy / security 的影响

- **eval**：无影响。
- **trace**：无影响，纯前端展示与文案改动。
- **deploy**：无 schema、迁移、依赖、环境变量变化。
- **security**：改动本身是把一个"会被拒绝"的服务从误导性的绿色"已配置"改为明确提示"服务暂不可用"，是安全可用性层面的修正方向（和 T2 的后端修复同向），没有引入新的信息泄露——`unavailable` 本来就是 T2 已经决定要暴露给前端的字段，这次只是正确消费它。

## 5. 交付状态

**已提交**到 `feat/account-modal-unavailable`（未 push，未合并，未touch `company_know_base`）。

提交 SHA 见下方 git log 实际输出（写作本报告时的占位说明：功能改动与本报告分两次提交，具体 SHA 以 `git log --oneline` 为准）。
