> 文档编号：ABCRND-1015（模拟数据，由 reviewer 评审后纳入）

---
title: 自建 GitLab 分支管理与日常开发规范
category: 工程
audience: 研发中心全员（164人）
owner: 平台组
version: 1
status: draft
---

本文件规定 abc co,ltd 研发中心在自建 GitLab 16.x (`git.abc-internal.com`) 中的分支生命周期管理、分支命名规则、主干保护策略、Commit Message 格式约定，以及四套环境对应的分支合并与拦截机制。本文档不包含代码审查（Code Review）的打分细则，不包含生产发布的灰度上线审批流程。研发中心全体 164 名工程师、Tech Lead、质量工程组测试人员及平台组 CI/CD 维护人员必须严格执行本规范。

---

### 一、研发环境与分支拓扑架构

根据公司架构基线，研发体系由「开发、测试、预发、生产」四套隔离环境构成。代码流转严格禁止跨层跳跃，必须按顺序向前推进。

```
[特性分支 feature/*] ──(MR)──> [开发分支 develop] ──(自动触发)──> [开发环境 Dev]
                                      │
                                      ▼ (MR)
[测试分支 test]      ──────────────(自动触发)─────────────> [测试环境 Test]
       │
       ▼ (拉出 release 分支)
[发布分支 release/v*] ──(MR)──> [预发分支 staging] ──(自动触发)──> [预发环境 Staging]
                                      │
                                      ▼ (MR + 双签审批)
[主干分支 main]      ──────────────(自动打 Tag)────────────> [生产环境 Prod (ACK)]
```

#### 环境与分支映射基线表

| 运行环境 | 对应代码分支 | 分支受保护级别 | 触发的自动化流水线 (GitLab CI) | 允许合入角色 | 数据访问边界 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **开发环境 (Dev)** | `develop` | Protected | 自动编译、单元测试、部署至 Dev 命名空间 | Developer, Maintainer | 仅限 Mock 数据与本地开发库 |
| **测试环境 (Test)** | `test` | Protected | 静态代码扫描 (SAST)、自动化冒烟与集成测试 | Developer, Maintainer | 仅限脱敏造数，禁止直连生产存储 |
| **预发环境 (Staging)** | `staging` / `release/*` | Protected (严格) | 自动化全量回归测试、依赖安全漏洞扫描 | 对应域 Tech Lead | 预发专用脱敏数据库，配置对齐生产 |
| **生产环境 (Prod)** | `main` | Protected (最高) | 制品推送至 Harbor 生产镜像库，生成不可变版本 Tag | 仅限 Maintainer (双签触发) | 真实生产环境（阿里云 ACK） |

---

### 二、分支分类与命名规范

除长期受保护的主干分支外，所有日常开发分支均为临时分支，任务完成后必须删除。分支命名一律使用全小写英文字母、数字、短横线 `-` 与斜杠 `/`，**严禁使用下划线、空格或中文字符**。

#### 1. 分支命名矩阵表

| 分支类型 | 命名格式规范 | 拉取来源 (Source) | 合并目标 (Target) | 典型业务场景与示例 | 生命周期 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **特性开发** | `feature/<jira-id>-<brief-desc>` | `develop` | `develop` | 订单域日常需求开发：<br>`feature/ORDER-1024-split-order` | 需求合入 `develop` 后由 GitLab 自动清理 |
| **日常缺陷** | `fix/<jira-id>-<brief-desc>` | `develop` 或 `test` | `develop` 或 `test` | 联调/测试阶段 Bug 修复：<br>`fix/INV-2048-stock-lock-leak` | 缺陷验证通过后立即删除 |
| **预发稳定** | `release/v<x.y.z>` | `test` | `staging` 与 `main` | 生产迭代封板前预发验证：<br>`release/v2.14.0` | 生产发布上线打 Tag 后删除 |
| **生产热修** | `hotfix/<jira-id>-<brief-desc>` | `main` | `main` 与 `develop` | 生产突发 P0/P1 级缺陷紧急止血：<br>`hotfix/SETTLE-3091-calc-round-err` | 验证上线并同步回 `develop` 后删除 |

#### 2. 正例与反例判别
- **正例**：`feature/ORDER-882-batch-query`、`fix/SETTLE-102-invoice-null-pointer`、`hotfix/DATA-501-kafka-offset-reset`
- **反例**：
  - `dev_zhangsan`（使用个人姓名作为分支名，缺乏任务关联与规范前缀）；
  - `feature-test-order`（未关联 Jira 单号，无法通过 GitLab Push Rules 自动化校验）；
  - `fix/BUG_修复库存超卖`（包含中文字符与大写下划线，导致 CI 容器脚本构建异常）。

---

### 三、提交信息（Commit Message）格式化约定

Git 提交信息严格遵循 Conventional Commits 规范，并且**必须强制关联 Jira 需求或缺陷单号**，以便与项目看板生命周期实现自动化双向联动。

#### 1. 提交结构标准
```text
<type>(<scope>): [<Jira-ID>] <subject>

[optional body]

[optional footer(s)]
```

#### 2. 字段详细规范
- **`type`（必需）**：必须为下述标准关键字之一：
  - `feat`：新增功能（对应 Jira Story/Task）；
  - `fix`：缺陷修复（对应 Jira Bug）；
  - `refactor`：重构代码（既非新增功能也非修复缺陷）；
  - `perf`：性能提升与查询优化；
  - `test`：补充或修改单元测试、集成测试；
  - `chore`：构建过程、依赖升级或辅助工具变动；
  - `docs`：仅涉及代码注释或 Markdown 文档修改。
- **`scope`（必需）**：指明模块或领域，如 `(order)`、`(inventory)`、`(settlement)`、`(infra)`。
- **`[Jira-ID]`（必需）**：必须大写并用英文方括号包裹，如 `[ORDER-1024]`。
- **`subject`（必需）**：简明描述本次变更的核心逻辑，首字母小写，结尾不加句号，长度限制在 50 个英文字符（或 30 个中文字符）以内。

#### 3. 正例与反例
- **正例**：
  ```bash
  feat(order): [ORDER-1024] add split delivery logic for bulk purchase
  fix(inventory): [INV-2048] fix concurrent lock timeout on redis cluster
  perf(settlement): [SETTLE-3091] optimize postgresql index for monthly bill query
  ```
- **反例**：
  - `update code`（无类型、无 Jira、无有效信息）；
  - `fix bug`（无法定位对应的业务缺陷与修改模块）；
  - `feat: [ORDER-1024] 完成代码编写`（缺少 scope 且描述流于形式）。

---

### 四、受保护分支与权限拦截机制

GitLab 16.x 服务端配置了刚性的保护策略与 Push Rules 钩子，从系统层面封死违规推送。

#### 1. 保护分支访问策略矩阵

| 分支模式 | 允许直接 Push | 允许发起 Merge Request | 允许执行 Merge 确认 | 强制开启的保护选项 |
| :--- | :--- | :--- | :--- | :--- |
| `main` | **No one (严禁任何人)** | Maintainer | 仅限 Maintainer (双签审批通过后) | • 勾选 Require merge request approvals<br>• 勾选 Reject force push<br>• 勾选 Allowed to delete: No one |
| `staging` | **No one** | Developer, Maintainer | 对应域 Tech Lead | • 勾选 Reject force push<br>• 勾选 Delete branch on merge |
| `test` | **No one** | Developer, Maintainer | Developer, Maintainer | • 勾选 Reject force push |
| `develop` | **No one** | Developer, Maintainer | 对应域 Tech Lead / 资深工程师 | • 勾选 Require code owner review<br>• 勾选 Reject force push |

#### 2. 服务端 Push Rules 硬性校验规则
GitLab 全局开启 Pre-receive 钩子，出现下列情形之一，服务端直接拒绝（Reject）本次操作：
1. **直接 Push 保护分支拦截**：任何向 `main`、`staging`、`test`、`develop` 的直接 `git push` 操作均被硬性拒绝，必须通过网页端发起 MR。
2. **禁止强推（Force Push）**：全仓库禁止使用 `git push --force` 或 `git push -f` 覆盖历史提交。
3. **Commit Message 正则校验**：服务端执行正则表达式校验：
   ```regex
   ^(feat|fix|refactor|perf|test|chore|docs)\(([a-z0-9_-]+)\):\s+\[[A-Z]+-[0-9]+\]\s+.+
   ```
   不匹配此格式的 Commit 提交在 `git push` 时直接被服务端打回。
4. **单文件大小限制**：单文件大小超过 **50MB** 的提交直接阻断；制品包、静态依赖必须上传至 Nexus 或 Harbor，严禁提交进代码仓库。

#### 3. 研发行为规范
- 【硬性要求】严禁以任何理由申请临时解除 `main` 分支的保护设置以绕过 MR 发版。
- 【硬性要求】MR 合并时必须勾选「Delete source branch」并选择「Squash commits」（压缩为一个规范提交），保持主干 Git 拓扑简洁明了。
- 【建议】工程师本地执行 `git config core.hooksPath .githooks`，启用项目统一提供的客户端钩子，在本地提前完成格式校验。

---

### 五、异常处理与求助通道

| 常见拦截报错 | 根因定位 | 快速处置方案 |
| :--- | :--- | :--- |
| `GL-HOOK-ERR: Commit message does not match regex...` | 历史某次提交的 Commit Message 缺失 Jira 单号或 Type 拼写错误。 | 本地执行 `git commit --amend`（若有多条使用 `git rebase -i`）修正提交格式后再 Push。 |
| `GitLab: You are not allowed to push code to protected branches on this project.` | 尝试直接推送代码至受保护的 `develop`、`test` 或 `main` 分支。 | 撤销直接推送，在本地创建 `feature/` 或 `fix/` 分支推至远端，随后在 GitLab 网页端发起 MR。 |
| `GL-HOOK-ERR: File exceeds size limit (50MB)...` | 错误将本地日志、编译生成的二进制文件或大模型权重包打包提交。 | 本地通过 `git filter-branch` 或 `git reset` 彻底从历史中剔除该文件，并加入 `.gitignore`。 |

- **代码仓库配置支持**：平台组 CI/CD 团队（飞书群：`[平台]GitLab基础设施支持`）
- **紧急 Hotfix 通道咨询**：平台组当班 SRE（飞书联系：`@当班SRE`）

---

### 六、本篇未覆盖

邻近工程生命周期规范详见专门规程：
- 代码评审（CR）打分标准、Jira 联动状态流转与单次 MR 行数门槛，见《代码评审（Code Review）与合并门禁规范》。
- 自动化冒烟测试脚本运行、质量门禁失败阻断标准，见《测试平台与发布质量门禁管理规范》。
- 生产环境发布窗口（10:00–16:00）、双签审批与 Kubernetes 滚动升级，见《生产发布与变更管理操作规程（SOP）》。
- 研发各套环境数据隔离与生产数据禁止反向回灌，见《研发运行环境管理与数据防回灌规范》。
