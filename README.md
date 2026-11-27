# 企业内部多模型知识助手（MVP）

基于 [AnythingLLM](https://github.com/Mintplex-Labs/anything-llm)（固定 commit `b0144700`，`v1.20.0-32`）构建的企业内部知识助手：两个部门各有自己的知识库，员工通过网页或官方 CLI 提问，回答带有可以定位到原文的引用；员工可以在两个模型端点之间选择；agent 能以员工本人的身份调用工单系统的 MCP 工具。

全程使用 mock 模型与 mock 工单系统，所有组件都运行在专属的 Colima 隔离环境中。

当前落地的版本是 `v0.1.0`（`main` 分支）。相对上游的基线保留为标签 `upstream-baseline-b0144700`。

## 能做什么

- **部门隔离**：部门就是工作区。检索在向量查询之前完成成员校验，其他部门的内容不会进入模型上下文。Web、开发者 API 与官方 CLI 使用同一身份、同一权限。
- **可靠的索引**：后台任务持久化，失败自动重试，也可以手动重试，服务重启后继续执行；更新与删除有明确的一致性策略，历史引用会变为"已删除"。
- **可以定位的引用**：引用带有页码与偏移，查看器高亮被引用的片段，原件可以按权限下载。
- **两个模型端点**：管理员为每个部门设置可选的模型，员工在白名单内选择本次对话的模型。
- **按用户执行的工具**：MCP 工具调用携带员工本人的凭证；写操作必须在网页中由本人确认，CLI 与 API 一律拒绝；每次调用都有审计记录。
- **复用上游**：真实缺口"API key 绑定用户"做成了独立的上游补丁；CLI 直接使用官方实现。

## 快速开始

前置条件：macOS、Colima、带 compose 插件的 Docker CLI。详见 [docs/startup.md](docs/startup.md)。

```bash
env/bin/vm-up      # 创建专属 VM（profile ckb）
env/bin/app-up     # 生成本地密钥，构建并启动应用栈（首次约 5 分钟）
env/bin/seed       # 播种演示数据
cli/build.sh       # 构建官方 CLI
env/bin/e2e        # 可选：重置后运行全部端到端测试（约 4 分钟）
```

打开 <http://127.0.0.1:13001>，用 `admin`、`alice`（研发部）或 `bob`（财务部）登录，口令在 `env/ckb.env` 中。按 [docs/demo.md](docs/demo.md) 走一遍演示路线。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/startup.md](docs/startup.md) | 前置条件、启动与日常命令、测试命令、常见问题 |
| [docs/demo.md](docs/demo.md) | 按角色的演示路线，以及每一步的截图 |
| [docs/architecture/architecture.md](docs/architecture/architecture.md) | 组件拓扑、身份与访问、权限强制点、文档生命周期、MCP 调用流程 |
| [docs/architecture/consistency-policy.md](docs/architecture/consistency-policy.md) | 更新与删除的一致性策略 |
| [docs/architecture/threat-model.md](docs/architecture/threat-model.md) | 威胁模型、缓解措施与残余风险 |
| [docs/architecture/adr-0001-base-selection.md](docs/architecture/adr-0001-base-selection.md) | 在 AnythingLLM、LibreChat、Onyx 之间的底座选型 |
| [docs/testing.md](docs/testing.md) | 测试分层；工程测试与模型效果评测的区别 |
| [docs/contributions.md](docs/contributions.md) | 复用清单、各单元改动、上游补丁边界、行为变化、后续工作 |
| [docs/validation/acceptance-report.md](docs/validation/acceptance-report.md) | AE1–AE8 与权限回归矩阵的测试映射和运行结果 |
| [docs/validation/ui/README.md](docs/validation/ui/README.md) | 界面运行验证的截图对照表 |
| [docs/plans/2026-11-27-001-feat-enterprise-knowledge-assistant-mvp-plan.md](docs/plans/2026-11-27-001-feat-enterprise-knowledge-assistant-mvp-plan.md) | 实施计划（需求、关键技术决策、实施单元） |
| [docs/solutions/](docs/solutions/) | 已解决问题的经验记录，按类别存放，带 YAML frontmatter（`module`、`tags`、`problem_type`）。目前有一篇：[在 ckb devbox 中运行 spec-first 收尾命令](docs/solutions/integration-issues/spec-first-closeout-helpers-in-ckb-devbox.md) |

## 目录结构

| 路径 | 内容 |
|---|---|
| `upstream/anything-llm/` | 上游源码（原样导入后原地修改），导入记录见 `upstream/UPSTREAM.md` |
| `patches/` | `0001-user-scoped-api-keys.patch`（可提交上游的增量）；`all.patch`（相对上游的全部改动） |
| `env/` | 隔离环境：VM、devbox、应用编排与命令脚本 |
| `services/mock-llm/`、`services/mock-mcp/` | mock 模型端点与 mock 工单系统（MCP） |
| `demo/` | 演示文档、生成脚本、播种脚本与故障注入脚本 |
| `tests/e2e/` | 端到端测试与验收矩阵 |
| `cli/` | 官方 anything-llm-cli 的构建脚本与包装 |
| `scripts/` | 补丁导出与验证 |
| `docs/` | 计划、架构、验证记录与贡献记录 |
