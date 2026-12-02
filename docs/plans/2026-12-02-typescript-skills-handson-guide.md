# TypeScript 与 `skills` 工作区能力：渐进式接入与上手实践指南

> **边界说明**：本仓库已完成 TypeScript 编译检查基础设施（`server/tsconfig.json`、`frontend/tsconfig.json`、`yarn typecheck` CI 门禁）与核心类型契约（`server/types/skill.ts`、`frontend/src/types/skill.ts`），并在下文给出 Prisma Schema 设计与实战练习题，**刻意未提前实现服务端校验路由、数据库迁移与前端状态管理**，供开发者亲手补全并对照验证。

---

## 一、为什么选择渐进式 TypeScript（`allowJs: true, checkJs: false, strict: true`）

本项目基于上游大型纯 JavaScript 代码库（AnythingLLM：`server/`、`frontend/`、`collector/`），直接将数百个 `.js`/`.jsx` 文件改为 `.ts`/`.tsx` 会带来高昂的维护与合流冲突成本。因此我们采用渐进式类型收敛策略：

1. **新边界与契约文件强类型化**：新增领域模型与前后端共享契约直接编写 `.ts` 文件（启用 `"strict": true`、`noEmit: true`），由 `tsc --noEmit` 在 CI 中硬拦截类型回归。
2. **存量 JS 零侵入共存**：`"allowJs": true` 允许 `.ts` 与现有 `.js`/`.jsx` 模块互相引用；`"checkJs": false` 避免存量上百个上游文件产生海量历史噪声。
3. **跨层单源契约（Contract-First）**：先在 `server/types/skill.ts` 与 `frontend/src/types/skill.ts` 锁定请求/响应 DTO、审批策略枚举与错误码，再动后端路由与前端 UI，杜绝字段漂移（Drift）。

---

## 二、类型契约文件概览

- 后端契约：[server/types/skill.ts](../../upstream/anything-llm/server/types/skill.ts)
  - `SkillScope`：`"system" | "workspace"`
  - `SkillApprovalMode`：`"none" | "web_confirm" | "blocked_non_web"`（与 MCP 写操作审批语义一致，非 Web 通道禁写）
  - `SkillDefinition`：技能标识（`slug`，格式 `/^[a-z0-9-]+$/`）、Prompt 模板、绑定工具白名单、Schema 版本与输入参数声明
  - `WorkspaceSkillBinding`：工作区（部门）级启用开关、角色白名单与审计标记
  - `SkillValidationResult`：统一的校验结果结构（`valid` + 结构化字段级 `errors`）
- 前端契约：[frontend/src/types/skill.ts](../../upstream/anything-llm/frontend/src/types/skill.ts)
  - `SkillListItem`、`UpsertWorkspaceSkillPayload`、`SkillChipToken`、`SkillStateSnapshot`

---

## 三、建议的 Prisma 数据模型设计（待亲手迁移）

在 `upstream/anything-llm/server/prisma/schema.prisma` 中新增两张表（注意与现有 `workspaces`、`users` 级联与索引习惯保持一致）：

```prisma
model skills {
  id              Int                @id @default(autoincrement())
  slug            String             @unique
  name            String
  description     String
  scope           String             @default("workspace") // "system" | "workspace"
  promptTemplate  String
  allowedTools    String             @default("[]") // JSON array of MCP tool names
  approvalMode    String             @default("web_confirm") // "none" | "web_confirm" | "blocked_non_web"
  inputSchemaJson String             @default("{}")
  createdByUserId Int?
  createdAt       DateTime           @default(now())
  updatedAt       DateTime           @updatedAt
  bindings        workspace_skills[]
}

model workspace_skills {
  id          Int        @id @default(autoincrement())
  workspaceId Int
  skillId     Int
  enabled     Boolean    @default(true)
  pinned      Boolean    @default(false)
  createdAt   DateTime   @default(now())
  updatedAt   DateTime   @updatedAt
  workspace   workspaces @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  skill       skills     @relation(fields: [skillId], references: [id], onDelete: Cascade)

  @@unique([workspaceId, skillId])
  @@index([workspaceId, enabled])
}
```

> 安全约束检查清单：
> - 工作区查询与修改必须先经过 `Workspace.getWithUser` 归属校验，非成员返回 `404`。
> - 若 `allowedTools` 声明了 MCP 工具，执行前必须与 `workspace.allowedMcpServers` 取交集，禁止通过 Skill 绕过部门工具白名单。
> - 若技能触发写工具（`approvalMode = "web_confirm"`），在 `/v1` 与 CLI 通道必须沿用 `CKB_AUTO_APPROVE_TOOLS` 拒绝策略，不得自动放行。

---

## 四、开发者上手实践路径（3 个独立任务）

### 任务 A：使用 Prisma Migrate 创建表并生成客户端
1. 将上方 `skills` 与 `workspace_skills` 模型合入 `upstream/anything-llm/server/prisma/schema.prisma`。
2. 在工作容器内生成迁移：
   ```bash
   env/bin/dx bash -lc "cd upstream/anything-llm/server && npx prisma migrate dev --name add_workspace_skills"
   ```
3. 验收标准：生成独立 `migration.sql`，且旧库升级后 `npx prisma generate` 无报错。

### 任务 B：实现后端 Skill 校验与部门隔离 API（TypeScript / ESM JSDoc）
1. 参考 `server/types/skill.ts` 中的 `SkillValidationResult` 与 `CreateSkillInput`，编写校验函数 `validateSkillInput(payload)`：
   - 校验 `slug` 仅允许小写字母、数字和连字符（长度 3–48），保留前缀不允许覆盖系统内置命令。
   - 校验 `promptTemplate` 长度上限与占位符（如 `{{input}}`）语法合法性。
   - 校验 `allowedTools` 与目标工作区 `allowedMcpServers` 的交集约束。
2. 在 Express 路由中挂载：
   - `GET /workspace/:slug/skills`（`validatedRequest` + 部门成员校验）
   - `PUT /workspace/:slug/skills/:skillSlug`（`admin` / `manager` 权限 + 审计日志写入）
3. 运行：
   ```bash
   env/bin/dx bash -lc "cd upstream/anything-llm && yarn typecheck && npx jest"
   ```

### 任务 C：实现前端 Skill 状态管理与 PromptInput 芯片化选择
1. 在 `frontend/src/models/skill.ts`（或 `.ts` hooks）中基于 `frontend/src/types/skill.ts` 的 `SkillStateSnapshot` 封装请求层与 Reducer/Hook（处理加载中、部门切换重置、403/404 错态）。
2. 在 `PromptInput` 中实现输入 `/skill` 或点击面板按钮选取已启用的真实数据库 `SkillListItem`（禁止前端写死列表），发送请求时传递 `skillSlug` 到后端，由后端拼接受信任的 `promptTemplate` 与工具交集约束。
3. 验收标准：`yarn typecheck`、`yarn lint:ci`、`yarn prod:frontend` 全部返回 `0`，并补充对应的 Jest 与 Playwright 测试验证未授权部门返回 `404`。
