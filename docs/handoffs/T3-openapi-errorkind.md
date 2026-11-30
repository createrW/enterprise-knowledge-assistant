# T3：openapi.json 补齐 index-jobs 的 errorKind 字段

- **任务代号**：N4 / T3（按用户指令，交付物文件名用 T3）
- **角色**：文档修复（纯文档，无代码改动）
- **Worktree**：`/Users/zy/Project/kaifa_1127/company_know_base-wt/docs-openapi-errorkind`（新建，原指令未指定 worktree，但 `git switch -c` 若在既有的 `codex-ckb-eval` worktree 执行会把那个 worktree 的签出分支从 `codex/ckb-eval` 切走，与本任务无关且有干扰风险，故新建专属 worktree 执行，不影响任何既有角色 worktree）
- **分支**：`docs/openapi-errorkind`
- **基线 commit**：`687cc16`（`docs(handoffs): 集成收尾报告 91-integration-final`）——已核对该 commit 同时被 `codex/ckb-integrate`、`feat/v0.2.0-production-readiness`、`fix/baseline-test-failures` 三个分支包含，即集成已完成后的状态
- **实现提交**：未提交（本次按原指令只做改动与验证，commit 由你决定节奏；如需我提交请明说）
- **受测工作区状态**：下文验证针对当前未提交的工作区状态执行

## 做了什么

只改了一个文件：`upstream/anything-llm/server/swagger/openapi.json`，在 `GET /v1/workspace/{slug}/index-jobs` 这一个端点（整份文件里唯一出现 "index-jobs" 路径的地方）：

1. **`description` 补充一段英文说明**（与文件全篇英文描述的既有风格一致，未转中文，理由见下"语言说明"）：`errorKind` 对全部工作区成员可见（不同于仅管理员可见的 `lastError` 原始错误文本）；为 `null` 直到任务发生过一次失败尝试；随后取值为 `missing_source`、`embedder_config`、`embedder_rate_limited`、`embedder_server_error`、`network`、`timeout`、`unknown` 之一；`missing_source`/`embedder_config` 为永久分类（任务直接终止为 `failed`，不再重试），其余五个为瞬时分类（任务带退避继续重试，仍可能最终 `succeeded`）。
2. **示例任务对象补上 `"errorKind": null`**，与示例里 `"hasError": false`（无错误的成功态）保持一致。

没有改动任何 `.js`/`.md`/其它文件；没有新增/删除任何 schema 结构、路径或字段以外的内容。

### 取值来源：直接读源码核实（未照抄任务描述文字）

`upstream/anything-llm/server/utils/DocumentIndexWorker/errorClassification.js`（原文引用）：

```js
const ErrorKind = Object.freeze({
  missingSource: "missing_source",
  embedderConfig: "embedder_config",
  embedderRateLimited: "embedder_rate_limited",
  embedderServerError: "embedder_server_error",
  network: "network",
  timeout: "timeout",
  unknown: "unknown",
});

const PERMANENT_KINDS = new Set([
  ErrorKind.missingSource,
  ErrorKind.embedderConfig,
]);
```

七个取值、`PERMANENT_KINDS` = `{missing_source, embedder_config}`，与任务描述一致；本报告的措辞按这段源码重新组织，不是照抄任务文字。

### 字段可见性核实：确认"对全部工作区成员可见"属实

- `models/documentIndexJob.js` 的 `present(job, {includeErrors=false})`：用解构 `const {lastError, lockedAt:_lockedAt, ...rest} = job` 把 `lastError`/`lockedAt` 从 `rest` 中剔除，`errorKind` 留在 `rest` 里**无条件返回**；只有 `lastError` 受 `includeErrors` 门控（`...(includeErrors ? {lastError} : {})`）。
- `endpoints/api/workspace/documents.js:270`（`GET /v1/workspace/:slug/index-jobs` 的实际 handler）：`{ includeErrors: !apiUser(response) || isAdmin(apiUser(response)) }`——普通工作区成员 `includeErrors` 为 `false`（拿不到 `lastError` 原始文本），但仍能拿到 `errorKind`。
- 结论：`errorKind` 确实对全部工作区成员可见，openapi.json 原有的"Error details are only included for administrators"这句话严格说只适用于 `lastError`，我在新增的句子里把两者的可见性差异写清楚了，避免读者误以为 `errorKind` 也要求管理员权限。

## 验证

```bash
node -e "const fs=require('fs'); const d=JSON.parse(fs.readFileSync('upstream/anything-llm/server/swagger/openapi.json','utf8')); console.log('OK, top-level keys:', Object.keys(d).length, 'paths:', Object.keys(d.paths).length);"
# 输出：OK, top-level keys: 6 paths: 74
# 退出码：0
```

```bash
git status --porcelain=v1
#  M upstream/anything-llm/server/swagger/openapi.json
git diff --stat
#  upstream/anything-llm/server/swagger/openapi.json | 5 +++--
#  1 file changed, 3 insertions(+), 2 deletions(-)
```

改动范围确认只有这 1 个文件、3 行新增 2 行删除（1 行 description 整句替换、`hasError` 行补逗号、新增 1 行 `errorKind`），与预期完全一致。

## 一个需要你知道的风险（未处理，超出"纯文档"范围）

`openapi.json` 疑似由 `swagger/init.js`（swagger-autogen 风格）从各路由文件里的 `#swagger.*` 注释块自动生成——本次改动对应的源头就是 `endpoints/api/workspace/documents.js` 第 221–253 行左右、`GET /v1/workspace/:slug/index-jobs` handler 上方的注释块，其 `example` 同样缺 `errorKind`，`description` 字符串与本次改动前的 `openapi.json` 逐字一致。**这个注释块本身是代码文件的一部分，按你"纯文档，无代码改动"的范围限定，本次未触碰它**。风险：如果日后有人重新运行生成脚本（而不是手工维护 `openapi.json`），这次的修复会被覆盖、打回缺字段的状态，除非同时更新 `documents.js` 里的这段注释。是否需要同步修这段注释（会变成"代码改动"，需要你另行授权），留给你判断。

## 未验证项

- 未验证 `swagger/init.js` 的具体生成规则与触发时机（CI 是否在某个阶段会重新生成并可能覆盖本次改动）——只是从注释与生成文件内容一致这一点推断出"疑似自动生成"，没有去读 `swagger/init.js` 本身或相关 CI 配置确认。
- 未对 `openapi.json` 做除 JSON 语法外的 OpenAPI/Swagger 规范级校验（如用 `swagger-cli validate` 或等效工具），因为任务验证要求只写明"确认仍是合法 JSON"。

## eval / trace / deploy / security 影响

无。本次只新增两行英文说明文字与一个示例字段到一份 OpenAPI 文档，不涉及任何运行时代码、数据库、部署编排或权限逻辑。

## 迁移 / 回滚影响

无。纯文本改动，`git checkout -- upstream/anything-llm/server/swagger/openapi.json` 即可完全回滚。

## 范围确认

- 未 push，未合并到任何分支。
- 未触碰 `company_know_base`（主 worktree）、`codex-ckb-eval`（我之前的 eval 任务 worktree）或其余任何既有角色 worktree。
- 本次新建的 worktree 与分支 `docs/openapi-errorkind` 是独立产物，只包含这一个文件的改动。
