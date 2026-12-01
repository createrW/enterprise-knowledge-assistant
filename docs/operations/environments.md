# 三栈环境隔离与真实模型接入指南

本项目将容器、数据卷、网络、密钥与端口按 `dev`、`test`、`live` 三个栈完全隔离，避免自动化测试或压测污染本地演示与真实模型运行环境。

## 三栈对比

| 栈（`CKB_STACK`） | `CKB_PREFIX` | 应用端口 | 可观测性端口 | 数据卷与密钥目录 | Mock 服务 | 允许破坏性操作 | 用途 |
|---|---|---|---|---|---|---|---|
| `dev`（默认） | `ckb` | `127.0.0.1:13001` | Jaeger `13002` | `ckb_app_storage`，`env/` | 启用 | 否（需显式 `--stack=dev`） | 日常开发与功能演示 |
| `test` | `ckb-test` | `127.0.0.1:13003` | Jaeger / Grafana `13004` | `ckb-test_app_storage`，`env/stacks/test/` | 启用 | 是（`CKB_ALLOW_DESTRUCTIVE=1`） | E2E、浏览器 E2E、并发压测与 CI |
| `live` | `ckb-live` | `127.0.0.1:13005` | Jaeger `13006` | `ckb-live_app_storage`，`env/stacks/live/` | 关闭 | 严禁（`ckb_require_destructive_stack` 拒绝） | Claude 官方 API 与自部署模型演示 |

跨栈仅共享只读/缓存类的依赖卷（`ckb_devhome`、`ckb_upstream_nm_*`、`ckb_mock_mcp_nm` 与 `ckb_pw_nm`）；数据库、LanceDB 向量库、上传文件、密钥与锁文件严格按栈隔离。`env/bin/verify-isolation` 会校验 Colima VM、Docker context、命名卷和回环端口策略。

## 安全护栏

- **测试与重置脚本保护**：`env/bin/e2e`、`env/bin/browser-e2e`、`env/bin/perf` 默认使用 `test` 栈，对 `live` 栈一律直接拒绝（退出码 2）；`env/bin/app-reset` 作用于当前 `CKB_STACK`（默认 `dev`），重置 `live` 栈必须显式传 `--yes-reset-live`。
- **容器标签校验**：`ckb_verify_container_stack` 在启动与操作容器前检查 Docker 标签 `ckb.stack`，防止串栈操作同名或跨栈容器。
- **密钥不入库**：`env/stacks/*/*`（除 `*.example` 模板外）已加入 `.gitignore`，运行脚本从不回显密钥内容；`env/stacks/test/` 与 `env/stacks/live/` 目录权限锁定为 `700`。

## 接入真实模型（`live` 栈）

`live` 栈默认关闭仓库内 mock LLM / mock MCP 容器（`CKB_WITH_MOCKS=0`），支持以下两类真实模型端点（通过 `CKB_MODEL_LABELS` 在前端显示中文标签）：

- **Claude 官方 API（`anthropic`）**：支持 `claude-sonnet-4-6` 与 `claude-opus-4-6`。
- **自部署 OpenAI 兼容端点（`generic-openai`）**：支持自定义网关 URL、API Token 与模型名称。

按以下步骤启用 `live` 栈：

1. 从模板复制并填写密钥（权限设为 `600`）：

```bash
cp env/stacks/live/secrets.env.example env/stacks/live/secrets.env
chmod 600 env/stacks/live/secrets.env
# 填写 ANTHROPIC_API_KEY、SELF_HOSTED_BASE_URL、SELF_HOSTED_API_KEY、SELF_HOSTED_MODEL
```

2. 生成环境配置并构建启动：

```bash
CKB_STACK=live env/bin/app-init
CKB_STACK=live env/bin/app-up
```

3. 按需播种结构与企业模拟语料（依赖工作区中已配置可用的嵌入端点）：

```bash
CKB_STACK=live env/bin/seed --corpus=abc-v1
```

4. 验证健康检查与隔离边界：

```bash
curl -sf http://127.0.0.1:13005/api/ready
CKB_STACK=live env/bin/verify-isolation
```

启动完成后访问 <http://127.0.0.1:13005> 即可在工作区模型选择器与系统设置“模型调用统计与延迟监控”（`/settings/model-stats`）中切换并观测真实模型。
