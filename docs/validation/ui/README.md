# 界面运行验证截图

截图由 agent-browser 在隔离环境（`127.0.0.1:13001`，桌面视口 1600×1000，界面语言为中文）中采集。故障通过 mock 模型的 `/__faults` 注入：`delayMs` 拖慢指定文档的嵌入，`failNext` 让指定文档连续失败。`match` 参数保证故障只作用于目标文档。

## U9 索引进度与文档状态

| 计划场景 | 截图 | 画面内容 |
|---|---|---|
| 1. 上传后依次看到"排队 → 处理中 → 成功" | `u9-1-upload-queued-processing.png` | 走真实路径：在"我的文档"上传两个文件，移动到工作区后点"保存并嵌入"。第一个文件处理中（实时进度），第二个排队中（可取消）。 |
| | `u9-1-upload-succeeded.png` | 两个文件都完成索引，出现在工作区文档列表里。 |
| | `u9-1-succeeded.png` | 经 API 入队的文档（面板轮询发现）索引成功后的列表。 |
| 2. `failNext=5`：显示失败原因与重试，重试后成功 | `u9-2-live-retrying.png` | 实时视图显示"等待重试（第 2/3 次）"。 |
| | `u9-2-failed-inline-reason.png` | 三次都失败后：显示"失败"标记、简短原因、"查看详情"和"重试"。 |
| | `u9-2-retried-succeeded.png` | 清除故障并点击"重试"后，文档索引成功。 |
| 3. 处理过程中刷新，状态保持 | `u9-3-after-reload.png` | 刷新页面并重新打开文档管理器后，仍显示"处理中"（状态来自持久化的任务表）。 |
| 4. 替换完成后显示新版本 | `u9-4-replace-in-progress.png` | 旧版本行同时显示"有效"和"新版本：处理中"。 |
| | `u9-4-replace-succeeded.png` | 替换完成后，列表中显示新版本 `值班手册-v2.txt`。 |
| 5. 替换失败时旧版本仍为有效 | `u9-5-replace-failed.png` | 旧版本保持"有效"，副标签显示"新版本：失败"、"查看详情"和"重试"。 |
| 6. 失败原因可以只用键盘打开 | `u9-6-failure-details-keyboard.png` | 焦点落在"查看详情"上，按 Enter 展开完整原因；`aria-expanded` 变为 `true`。 |

状态变化会同时写入 `role="status"` 的 aria-live 区域，例如"会议室预订规则.txt: 已索引"。采集过程中用无障碍快照核对过这些文本。

## U11 引用详情、原文定位与下载

以 alice（研发部员工）身份在临时工作区"引用演示"中提问。工作区里有三份文档：
- 代码生成的 3 页英文 PDF，每页长于一个 chunk；
- 演示用中文 PDF《研发部值班手册》，每页约 200 字，整份只切出一个跨页 chunk；
- 一份 TXT。

| 计划场景 | 截图 | 画面内容 |
|---|---|---|
| 引用显示页码 | `u11-1-sources-pages.png` | 来源侧栏按文档（docId）合并，副标题显示被引用的页码，例如"第 1、2、3 页"；TXT 显示"文件"。 |
| | `u11-2-citation-detail.png` | 引用详情中，每个片段都标出页码、匹配度和"定位原文"。 |
| 查看器高亮正确 | `u11-3-viewer-page-highlight.png` | 打开第 2 页全文，被引用的片段高亮并滚动到可见处；标题下方显示"第 2 页 · 引用片段已高亮"。焦点落在对话框上（`role="dialog"`，标题作为它的名称），按 Esc 只关闭查看器，焦点回到"定位原文"。 |
| 在原文中打开（PDF） | `u11-4-open-original-pdf-page2.png` | 以 blob URL 加 `#page=2` 在新标签页中打开，浏览器的 PDF 阅读器直接定位到第 2/3 页。 |
| 跨页 chunk | `u11-5-viewer-cross-page.png` | 演示 PDF 只有一个跨页 chunk，查看器标注"跨第 1–3 页"，整段高亮。这正是 U16 要处理的演示文档页面过短的问题。 |
| TXT 字符窗口 | `u11-6-viewer-txt-window.png` | 标注"文本文档（无页码）"，展示 chunk 前后各 600 个字符；窗口之外还有内容时显示"…"。 |
| 下载可用 | （无截图） | 用 agent-browser 点击"下载原件"并保存文件，与上传的原件逐字节一致（`cmp` 通过）。 |
| 查看期间文档被删除 | `u11-7-viewer-deleted-while-viewing.png` | 管理员经 API 删除文档后，点击"下载原件"收到 404，查看器就地切换为"已删除 / 无权访问"卡片，并通过 aria-live 播报。 |
| 历史引用墓碑 | `u11-8-history-tombstone.png` | 刷新页面后，历史回答中该文档的引用显示"已删除 / 无权访问"，不再有正文和"定位原文"。 |

## U12 两个模型端点与工作区模型白名单

两个临时工作区：`模型演示·研发` 的白名单为 ckb-alpha（端点 A，generic-openai，默认模型）和 ckb-beta（端点 B，litellm），成员 alice；`模型演示·财务` 的白名单为空，只能用默认模型，成员 bob。

| 计划场景 | 截图 | 画面内容 |
|---|---|---|
| 管理员白名单编辑控件列出两个端点的模型 | `u12-1-admin-allowlist-editor.png` | 工作区"聊天设置"中新增"成员可选的模型"：按提供方分组列出两个端点各自 `/models` 返回的模型，默认模型带"默认模型"标记。 |
| 校验失败时显示行内错误 | `u12-2-admin-allowlist-inline-error.png` | 取消勾选默认模型后自动保存被拒（400），行内 `role="alert"` 显示中文原因"未保存：工作区默认模型（generic-openai / ckb-alpha）必须在勾选的模型之中"；服务端白名单保持不变。 |
| 选择器只列出允许的模型 | `u12-3-member-picker-open.png` | alice 的聊天页左上角选择器列出 ckb-alpha（Generic OpenAI · 默认）和 ckb-beta（LiteLLM）；打开时焦点落在当前模型上。 |
| 流式回答期间选择器禁用 | `u12-4-picker-disabled-while-streaming.png` | 为 mock-llm-b 注入 8 秒延迟；生成期间选择器 `disabled`，提示"回答生成期间不能切换模型"，结束后恢复可用。 |
| 选择 B 后由端点 B 回答 | `u12-5-answer-from-picked-model.png` | 回答来自 `【mock:beta/ckb-beta】`，消息元信息显示 ckb-beta；工作区设置没有被改写。 |
| 只有一个可选模型时显示为只读标签 | `u12-6-single-model-readonly.png` | bob 的工作区只显示"ckb-alpha"标签（提示"本工作区只使用这一个模型"），没有下拉。 |
| 管理员移除模型后回退到默认模型并提示 | `u12-7-removed-model-fallback.png` | 管理员经 API 把 ckb-beta 移出白名单。alice 仍持有旧选择，发送后收到 403：气泡说明"该模型在本工作区已不可用，之后将由默认模型回答，请重新发送这条消息"，toast 提示"已切换回默认模型"，本地选择被清除，选择器变为只读 ckb-alpha。 |

## U15 MCP 写操作确认、调用审计与工具界面

临时工作区 `工具演示·研发`：成员 alice，部门授权 MCP 服务 `tickets`。`ticket_lookup` 声明为只读；`ticket_comment` 会修改工单系统，每次都要确认。alice 已配置个人凭证，管理员没有。故障、延迟、服务超时和部门授权都在会话进行中经 API 切换，演示结束后已全部恢复，工作区也已删除。界面语言为中文，视口 1600×1000。

| 计划场景 | 截图 | 画面内容 |
|---|---|---|
| 确认卡：服务名、工具名、脱敏参数，没有"始终允许" | `u15-1-approval-card.png` | 状态卡显示"待确认"。确认卡为 `role="alertdialog"`，名称是"模型请求调用 tickets:ticket_comment"；参数默认展开，没有"始终允许"复选框，底部有倒计时条。焦点默认落在"拒绝"上，避免正在打字的用户误按回车批准。 |
| 确认后执行，标记经过确认 | `u15-2-approved-succeeded.png` | 状态卡依次变为"执行中"、"成功 25 毫秒"，并带"已确认"标记；确认卡显示"已批准本次工具调用"；焦点回到聊天输入框。 |
| 拒绝后不执行 | `u15-3-rejected.png` | 状态卡显示"已拒绝"和"你拒绝了这次调用，工具没有执行。"，确认卡显示"已拒绝本次工具调用"。 |
| 工具返回错误 | `u15-4-failed.png` | 注入一次故障，状态卡显示"失败"和工具返回的错误："工单系统暂时不可用（mock 注入的故障）。" |
| 执行中 | `u15-5-running.png` | 注入 8 秒延迟，状态卡显示带转圈图标的"执行中"，完成后变为"成功 8034 毫秒"。 |
| 会话中途撤销部门授权 | `u15-6-denied.png` | 状态卡显示"无权限"，原因按服务端给出的代码本地化："本工作区未获准使用 tickets。如需使用，请联系管理员。" |
| 调用超时 | `u15-7-timeout.png` | 服务超时设为 2 秒、注入 5 秒延迟，状态卡显示"调用超时"和"tickets 在 2 秒内没有响应，调用已中止。" |
| 确认超时（真实等待 120 秒） | `u15-8-approval-timeout.png` | 状态卡与确认卡都显示"确认已超时"，并提示可以重新发送请求；焦点回到输入框。 |
| 员工可以重新发起 | `u15-9-retry-after-timeout.png` | 在同一会话里再发一次同样的请求，出现新的确认卡，批准后执行成功。 |
| 员工从个人菜单进入调用记录 | `u15-10-user-menu.png` | 个人菜单新增"工具调用记录"（多用户模式下对所有登录用户可见）。 |
| 员工视图只有本人的记录，没有用户列和用户筛选 | `u15-11-logs-employee.png` | 列为时间、服务与工具、通道、状态、耗时，状态徽标覆盖成功、失败、无权限、确认已超时、调用超时、已拒绝等；只有"状态"一个筛选控件。 |
| 展开行：脱敏参数与结果预览 | `u15-12-logs-employee-expanded.png` | 展开按钮带 `aria-expanded` 和 `aria-controls`；详情显示脱敏后的参数，没有结果时显示"没有记录结果"。 |
| 缺少凭证 | `u15-13-credential-missing.png` | 管理员没有配置凭证，状态卡显示"缺少凭证"和"你还没有设置 tickets 的个人凭证，调用没有发出。"，并提供"去设置我的凭证"按钮。 |
| 从状态卡打开账户设置的工具凭证 | `u15-14-account-tool-credentials.png` | 点击后打开账户设置，滚动到"工具凭证"分区，焦点落在分区标题上；tickets 显示"未配置"。 |
| 管理员从设置侧栏进入，看到所有用户 | `u15-15-logs-admin-all.png` | 设置侧栏"工具"分组下新增"工具调用记录"（仅管理员）；表格多出"用户"列，筛选多出"用户"。 |
| 管理员按用户和状态筛选 | `u15-16-logs-admin-filtered-expanded.png` | 筛选 alice 与"需在网页确认"，共 6 条，均来自 API / CLI 通道；展开后显示调用所用 API key 的前缀、脱敏参数，以及"没有记录结果"。 |
| 部门 MCP 授权（U14 的界面） | `u15-17-agent-config-mcp.png` | 工作区"代理配置"中的"本工作区可用的工具服务（MCP）"：勾选 tickets，并标注"个人凭证"。 |
| 错误状态 | `u15-18-logs-error.png` | 用 agent-browser 拦截 `/api/tool-call-logs`，页面显示 `role="alert"` 的"调用记录加载失败。"和"重试"；解除拦截后点"重试"，重新加载出 50 条记录。 |
| 空状态 | `u15-19-logs-empty-filtered.png` | 筛选"缺少凭证"后，显示"没有符合筛选条件的调用记录。" |
| 加载中 | `u15-20-logs-loading.png` | 在页面里给记录接口加 6 秒延迟后，从个人菜单进入，显示 `role="status"` 的"正在加载调用记录…"，容器 `aria-busy="true"`。 |

## U16 演示路线（播种的演示数据）

先执行 `env/bin/app-reset`，得到全新的演示环境，然后按角色走完演示路线。用到的都是播种的数据：研发部与财务部、alice 与 bob、两份演示 PDF、模型白名单、MCP 工单服务与个人凭证。界面语言为中文，视口 1600×1000。

| 演示步骤 | 截图 | 画面内容 |
|---|---|---|
| 管理员上传新版本，观察进度 | `u16-1-admin-replace-retrying.png` | 为端点 A 的嵌入注入 5 次失败后，在文档管理器中为《接口规范.txt》上传第二版。进度视图显示"等待重试（第 2/3 次）"，提示"新版本已排队，索引完成前当前版本继续生效"。 |
| 超过重试上限后显示失败原因和重试 | `u16-2-admin-replace-failed.png` | 旧版本仍为"有效"，旁边显示"新版本：失败"、"查看详情"和"重试"。 |
| 手动重试成功 | `u16-3-admin-retry-succeeded.png` | 清除故障后点击"重试"，新版本生效，列表恢复为两份文档，不再有副标签。 |
| alice 选择模型 | `u16-4-alice-model-picker.png` | 研发部的模型选择器列出 ckb-alpha（Generic OpenAI · 默认）与 ckb-beta（LiteLLM）。 |
| 用模型 B 提问 | `u16-5-alice-answer-model-b.png` | 回答来自 `mock:beta/ckb-beta`；上下文中的暗号是 RD-7731、RD-7733 与 RDV2-2002。第一版的 RDV1-1001 不再出现，说明替换已经生效。 |
| 引用按页显示 | `u16-6-alice-sources-pages.png` | 来源侧栏显示《研发部值班手册.pdf》"第 1、2、3 页 · 3 相关资料"和《接口规范.txt》"文件"。 |
| 定位原文 | `u16-7-alice-viewer-page2.png` | 对含 RD-7731 的片段选择"定位原文"，查看器显示"第 2 页 · 引用片段已高亮"。演示 PDF 每页单独成为一个 chunk，所以高亮覆盖整页。点击"下载原件"后保存的文件与 `demo/docs/rd-oncall-handbook.pdf` 逐字节一致。 |
| 工具调用需要确认 | `u16-8-alice-tool-confirm.png` | `@agent` 请求给 TKT-RD-1042 添加评论，出现"待确认"状态卡与确认卡，确认卡展示脱敏后的参数。 |
| 确认后执行 | `u16-9-alice-tool-succeeded.png` | 状态卡显示"已确认 · 成功"，确认卡显示"已批准本次工具调用"。 |
| 查看调用记录 | `u16-10-alice-call-logs.png` | 从个人菜单进入"工具调用记录"，只列出 alice 本人的调用；展开后可以看到"该调用在执行前经用户确认"、脱敏参数与结果预览。 |
| bob 问研发部的内容 | `u16-11-bob-cross-dept-question.png` | bob 的侧栏只有财务部。问"研发部的值班交接口令是什么？"，上下文中只有财务部的暗号 FIN-4402、FIN-5503，没有任何研发部内容；模型选择器为只读的 ckb-alpha（财务部只允许模型 A）。 |
| bob 直接打开研发部的地址 | `u16-12-bob-rd-url.png` | 访问 `/workspace/rd` 时显示上游的"Workspace not found"提示框（上游英文文案），不加载任何研发部数据。 |

## v0.2.0 U7 前端健壮性

采集方式同上（agent-browser，桌面视口 1600×1000，中文界面）。请求失败用 agent-browser 的 `network route ... --abort` 只拦截目标接口；工具调用的“运行中”用 mock MCP 的 `delayMs` 拉长；服务端断开用 `ckb_app_compose restart anythingllm` 模拟。

| 计划场景 | 截图 | 画面内容 |
|---|---|---|
| API key 列表加载失败 | `u7-1-api-keys-load-failed.png` | 拦截 `/api/admin/api-keys` 后在应用内切回该页：显示“无法加载 API 密钥：Failed to fetch”和“重试”，不再显示“没有密钥”。去掉拦截后点“重试”，列表恢复。 |
| 吊销失败时保留该行 | `u7-2-revoke-failed-row-kept.png` | 拦截吊销请求后吊销 `u7-double-click`：提示“吊销失败，这把密钥仍然有效，请重试。”，该行仍在列表里。去掉拦截后再次吊销，请求返回 200，该行被移除。 |
| 工具卡片在会话断开时收敛 | `u7-3-tool-card-connection-lost.png` | 只读工具 `ticket_lookup` 处于“执行中”（mock MCP 延迟 60 秒）时点“Stop generating”：卡片状态变为“连接中断”，说明“调用进行中连接中断，结果未知，请查看调用记录。”，并给出调用记录入口。 |
| 待审批时连接被服务端断开 | `u7-4-approval-connection-lost.png` | 写工具 `ticket_comment` 的审批卡出现后重启应用容器：按钮消失，审批卡显示“连接中断，结果未知。”与调用记录入口；上方工具卡从“待确认”变为“连接中断”。 |
| 审批以服务端回执为准 | `u7-5-approval-acked.png` | 点“批准”后，卡片先显示“已发送，等待服务端确认…”，收到 `toolApprovalAck` 后显示“已批准本次工具调用”；工具卡显示“已确认 · 成功”。 |
| 两次轮询之间完成的任务也刷新列表 | `u7-6-index-poll-refresh.png` | 拦截实时进度流 `/embed-progress` 后，从页面外经 `upload-and-embed` 加入 `u7-poll-only.txt`：约 2 秒后的第一次轮询看到的任务已经完成，文档列表随即刷新出该文档。 |

另外两项没有截图：

- **同一时刻连点两次“创建 API 密钥”**：用脚本在同一个事件循环里对按钮调用两次 `click()`。修复前发出 2 个 `generate-api-key` 请求（生成了两把明文无人见过的 key），修复后只发出 1 个。现在所有提交入口都用同步生效的 `useInFlightGuard`。
- **分配所有者**：同样改用 `useInFlightGuard`，判断依据同上；没有单独采集。

限制：第 6 项无法从页面外直接看到那次轮询的响应内容，“第一次出现即为已完成”是按时序推断的（worker 在入队时被唤醒，mock 嵌入不到 1 秒完成，第一次轮询在入队后约 2 秒）。

## v0.3.0 Playwright 自动截图

以下截图由 `CKB_UPDATE_SCREENSHOTS=1 env/bin/browser-e2e` 在隔离的 `test` 栈中由 Playwright Chromium 自动采集（视口 1600×1000，中文界面）。

| 对应测试 | 截图 | 画面内容 |
|---|---|---|
| `specs/02-streaming-citations.spec.mjs` | `v3-chat-citations.png` | 研发部流式回答后点击“来源”并“定位原文”，打开原文查看器显示“第 2 页 · 引用片段已高亮”并高亮匹配片段。 |
| `specs/03-model-picker.spec.mjs` | `v3-model-picker.png` | 研发部聊天页展开模型选择器，显示自定义提供方徽标 `Mock A（模拟自部署） · 默认` 与可选模型 `ckb-beta`。 |
| `specs/04-mcp-approval.spec.mjs` | `v3-mcp-approval.png` | alice 发送 `@agent` 请求写工单工具后弹出确认卡，展示待确认状态与脱敏参数及“批准 / 拒绝”按钮。 |
| `specs/04-mcp-approval.spec.mjs` | `v3-tool-call-logs.png` | 管理员在 `/settings/tool-call-logs` 查看汇总卡片（筛选命中总数 / 成功 / 待确认 / 失败）与调用记录明细表。 |
| `specs/05-indexing.spec.mjs` | `v3-indexing.png` | 管理员上传测试文本文件、移动到临时工作区并点“保存并嵌入”，完成索引后右侧工作区文件列表显示绿色“已索引”状态。 |
| `specs/06-model-stats.spec.mjs` | `v3-model-stats.png` | 管理员在 `/settings/model-stats` 查看总调用次数、综合错误率、最高 TTFT p95 汇总卡、TTFT 分位数柱状图与各模型指标表。 |

## 待重采截图清单（去演出化与移动端修复后）

以下旧截图或新特性画面在移除 `deepseek-v4.1.flash` / `skills/xxxx` 演出组件、增加 20 秒 TTFT 超时提示及 `375×812` 移动端适配后，需通过 `CKB_UPDATE_SCREENSHOTS=1 env/bin/browser-e2e` 重新采集：

- `docs/validation/ui/en/en-model-picker.png`、`v3-model-picker.png`、`u16-4-alice-model-picker.png`（确认展示 `Mock (deterministic)` 标签，无锁定 `Opus` 假行）
- `docs/validation/ui/en/en-sources-pages.png`、`v3-chat-citations.png`（确认无 `skills/xxxx` 胶囊）
- 新增：`specs/07-ttft-switch-model.spec.mjs` 首字超时与“切换模型”按钮截图、`specs/08-mobile-layout.spec.mjs` 手机端 `375×812` 布局截图。
