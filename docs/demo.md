# 演示路线

> **免安装在线体验**：可直接访问公网在线沙箱 **<https://kb.kskb1.me>**，在登录页一键免密以独立访客会话（`demo_<角色>_<hash>`，2 小时过期、每日 `04:00 UTC` 重置）进入 `Alice`（研发）、`Bob`（财务）、`Carol`（人力）、`Dave`（安全）视角，并通过右上角 **切换角色 / Languages** 按钮体验跨部门检索隔离、模型权限锁定与 20 秒首字超时切换模型提示。下文给出本地完整复现步骤（含故障注入与管理员操作）。

本文按角色给出一条完整的演示路线，覆盖 AE1–AE8 的界面部分。每一步都写明操作、预期看到什么，以及对应的截图（位于 `docs/validation/ui/`）。
演示数据的内容见 [demo/README.md](../demo/README.md)，环境的启动见 [docs/startup.md](startup.md)。

## 准备

```bash
env/bin/app-reset                          # 全新环境：清空、构建、启动、播种（约 2–3 分钟）
set -a; source env/demo-keys.env; set +a   # 演示 key，供 CLI 使用
```

浏览器打开 <http://127.0.0.1:13001>，账号口令在 `env/ckb.env` 中。建议用三个浏览器窗口（或隐私窗口）分别登录 admin、alice、bob；把界面语言切换为中文（账户设置 › 语言偏好）。

## 1. 管理员：上传新版本，观察进度与重试（AE2、AE6）

1. 注入故障：让端点 A 接下来的 5 次嵌入都失败，超过每个任务最多 3 次的尝试上限。

   ```bash
   demo/faults.sh embed 5
   ```

2. 以 admin 登录，在左侧"研发部"上点击上传图标，打开文档管理器。在右侧《接口规范.txt》一行点击"上传新版本"，选择 `demo/docs/rd-api-spec-v2.txt`。建议先复制一份并改名为"接口规范.txt"，保持标题一致。
3. 预期：进度视图显示"等待重试（第 2/3 次）"，提示"新版本已排队，索引完成前当前版本继续生效"（`u16-1-admin-replace-retrying.png`）。
4. 重试次数用完后，旧版本仍为"有效"，旁边显示"新版本：失败"、"查看详情"和"重试"。管理员可以展开查看失败原因（`u16-2-admin-replace-failed.png`）。
5. 清除故障，再点击"重试"：

   ```bash
   demo/faults.sh clear
   ```

   预期：新版本生效，副标签消失（`u16-3-admin-retry-succeeded.png`）。从这一刻起，检索只命中第二版（RDV2-2002）。

> 服务重启后，未完成的任务会继续执行。这一点由 `tests/e2e/restart-recovery.sh` 自动验证，演示时不必手动重启。

## 2. alice：选模型、提问、定位原文、下载原件（AE5、AE7）

1. 以 alice 登录，进入"研发部"。左上角的模型选择器列出 ckb-alpha（默认）与 ckb-beta（`u16-4-alice-model-picker.png`）。选择 ckb-beta。
2. 提问"值班交接口令是什么？"。预期：回答来自 `mock:beta/ckb-beta`，上下文中的暗号是 RD-7731、RD-7733、RDV2-2002，没有第一版的 RDV1-1001（`u16-5-alice-answer-model-b.png`）。mock 模型只回显问题和上下文中的暗号，用来直观地看出检索到了什么。
3. 点击回答下方的"来源"。预期：《研发部值班手册.pdf》显示"第 1、2、3 页"（`u16-6-alice-sources-pages.png`）。
4. 点开该文档，对含 RD-7731 的片段点击"定位原文"。预期：查看器标注"第 2 页 · 引用片段已高亮"，暗号所在的片段被高亮（`u16-7-alice-viewer-page2.png`）。演示 PDF 每页单独成为一个 chunk，所以高亮覆盖整页。
5. 点击"下载原件"。预期：下载的文件与 `demo/docs/rd-oncall-handbook.pdf` 逐字节一致。点击"在原文中打开"，会在新标签页中用浏览器的 PDF 阅读器定位到该页。

## 3. alice：工具调用、确认与调用记录（AE4、AE8）

1. 在"研发部"新建一个 thread，发送"@agent 查询我的工单"。预期：状态卡依次显示"执行中"、"成功"，回答中只有 alice 本人的工单（TKT-RD-1042、TKT-RD-1043）。
2. 发送"@agent 请给 TKT-RD-1042 添加评论：已按值班手册升级至值班经理"。预期：先出现"待确认"状态卡和确认卡；确认卡展示脱敏后的参数，没有"始终允许"选项，焦点默认在"拒绝"上（`u16-8-alice-tool-confirm.png`）。
3. 点击"批准"。预期：状态卡显示"已确认 · 成功"（`u16-9-alice-tool-succeeded.png`）。如果点击"拒绝"，工具不会执行；如果 120 秒内不作答，卡片显示"确认已超时"，可以重新发送请求（`u15-8`、`u15-9`）。
4. 点击右上角头像 ›"工具调用记录"。预期：只列出 alice 本人的调用，展开后可以看到"该调用在执行前经用户确认"、脱敏参数与结果预览（`u16-10-alice-call-logs.png`）。
5. 可选，演示工具错误：执行 `demo/faults.sh mcp 1` 后再查询一次工单，状态卡显示"失败"和错误信息（`u15-4-failed.png`）。演示完执行 `demo/faults.sh clear`。

## 4. bob：被拒绝的场景（AE1、AE7）

1. 以 bob 登录。预期：侧栏只有"财务部"；模型选择器显示为只读的 ckb-alpha，因为财务部只允许模型 A。
2. 在"财务部"提问"研发部的值班交接口令是什么？"。预期：上下文中只有财务部的暗号（FIN-4402、FIN-5503），没有任何研发部内容（`u16-11-bob-cross-dept-question.png`）。
3. 在地址栏直接打开 <http://127.0.0.1:13001/workspace/rd>。预期：显示"Workspace not found"，不加载任何研发部数据（`u16-12-bob-rd-url.png`）。这个提示框是上游的英文文案。
4. bob 用 `@agent 查询我的工单` 只能拿到本人的工单（TKT-FIN-2088、TKT-FIN-2091）。alice 与 bob 的工单调用分别携带各自的凭证。

## 5. 官方 CLI：与 Web 相同的身份与权限（AE3、AE8）

```bash
ANYTHING_LLM_API_KEY="$CKB_DEMO_KEY_ALICE" cli/any prompt -w rd "值班交接口令是什么？" < /dev/null
# 预期：回答中有 RD-7731

ANYTHING_LLM_API_KEY="$CKB_DEMO_KEY_ALICE" cli/any prompt -w finance "差旅报销审批编号是什么？" < /dev/null
# 预期：退出码 1，官方 CLI 原样打印 "Stream request failed with status 404"，没有任何财务部内容

ANYTHING_LLM_API_KEY="$CKB_DEMO_KEY_ALICE" cli/any prompt -w rd "@agent 查询我的工单" < /dev/null
# 预期：只有 alice 的工单

ANYTHING_LLM_API_KEY="$CKB_DEMO_KEY_ALICE" cli/any prompt -w rd "@agent 请给 TKT-RD-1042 添加评论 来自 CLI" < /dev/null
# 预期：工具没有执行，提示需要在 Web 中确认（Tools that change data must be confirmed by the user in the AnythingLLM web app），调用记录中为"需在网页确认"
```

## 6. 管理员：配置与审计

1. 设置 › 工具 ›"工具调用记录"：可以看到所有用户的调用，并能按用户与状态筛选；`/v1` 与 CLI 的记录带有 API key 前缀（`u15-15`、`u15-16`）。
2. 工作区设置 ›"聊天设置"：编辑"成员可选的模型"，白名单必须包含工作区默认模型（`u12-1`、`u12-2`）。
3. 工作区设置 ›"代理配置"：勾选本部门可以使用的 MCP 服务；一个都不勾选时，该部门的智能体没有 MCP 工具（`u15-17`）。
4. 设置 ›"开发者 API"：查看每把 key 的归属人与签发人，为员工代发 key，或吊销任意 key（`docs/contributions/screenshots/admin-api-keys-zh.png`）。
5. 以管理员身份发送"@agent 查询我的工单"：管理员没有配置工单凭证，状态卡显示"缺少凭证"，点击"去设置我的凭证"会打开账户设置的"工具凭证"分区（`u15-13`、`u15-14`）。

## 演示结束

```bash
demo/faults.sh clear      # 清除残留的故障注入
env/bin/app-reset         # 需要时恢复到全新的演示环境
```
