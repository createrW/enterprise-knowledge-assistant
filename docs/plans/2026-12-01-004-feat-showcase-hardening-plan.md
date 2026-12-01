# 实施计划：作品集级强化（环境隔离 · 多模型 · 端到端压测 · 浏览器 E2E · UI 提升 · 企业语料）

> 关联调研摘要：[2026-12-01-003-research-summary.md](./2026-12-01-003-research-summary.md)

## 背景与目标

本分支（`feat/showcase-hardening`，在独立 worktree `/Users/zy/Project/kaifa_1127/company_know_base-wt/showcase-hardening` 开发）在现有企业内部多模型知识助手（v0.2.0）基础上，从工程质量、实用性与展示效果全面升级：
1. **三栈隔离**：同 VM 内并存 `dev`（演示，13001）、`test`（自动化测试与压测，13003）、`live`（真实模型，13005），互不串库、互不误打，共享依赖缓存卷。
2. **多模型接入**：打通 Claude 官方 API（`claude-sonnet-4-6` / `claude-opus-4-6`）与自部署 OpenAI 兼容端点，在 `/metrics` 新增 `ckb_llm_ttft_seconds` 直方图。
3. **端到端压测（核心亮点）**：修正 Coordinated Omission 的开环 Node.js SSE 压测器（测 TTFT / ITL / E2E 的 p50/p95/p99 与跨部门泄露）+ Grafana k6 混合接口压测 + 阈值门禁 + Markdown/Mermaid 报告。
4. **Playwright 浏览器 E2E**：容器化真浏览器覆盖部门隔离、流式引用高亮、模型选择、MCP 写操作确认、文档索引与模型观测页。
5. **UI 细节与模型观测页**：新增管理员模型延迟/吞吐观测面板 `/settings/model-stats`，修复白名单编辑器过滤嵌入模型与状态回滚、补齐 `zh-CN` 本地化与模型选择器交互。
6. **模拟企业语料（abc co,ltd）**：在 2 小时后按合规与可执行性两份 reviewer 结论排除未修复的 `legal` 级违规文档后导入。

## 关键基础设施决策（Colima VM 与 worktree 挂载）

- 规划核查发现 `ckb` Colima VM（`~/.colima/ckb/colima.yaml`）原先仅挂载主仓库路径 `/Users/zy/Project/kaifa_1127/company_know_base`，且宿主机剩余磁盘约 19 GiB，新建独立 VM 磁盘风险高。
- 采用方案 A：在 `~/.colima/ckb/colima.yaml` 追加挂载 worktree 路径并重启 `ckb` VM；同步扩展 `env/bin/vm-up`（`CKB_VM_EXTRA_MOUNTS`）和 `env/bin/verify-isolation`（白名单为 `git worktree list --porcelain`），按栈隔离 `${CKB_PREFIX}-devbox`（共享 `ckb_devhome` / `ckb_upstream_nm_*` / `ckb_mock_mcp_nm` 命名卷，Playwright 依赖独立卷 `ckb_pw_nm`）。本分支不修改上游 `package.json` / `yarn.lock`。

## 调研补充的协议与工程要点

- **Anthropic SDK v0.39.0**：`ANTHROPIC_BASE_URL` 自动读取且不能带 `/v1` 后缀（mock 端 `http://mock-llm-c:8080`）；SSE 严格按 `message_start → content_block_start → content_block_delta → content_block_stop → message_delta → message_stop` 6 段发送；Claude 4.6 不传互斥参数（`AnthropicLLM` 已省略 `temperature`）。
- **限流与认证**：经读取 `rateLimits.js`，`/api/v1` 仅对未知 API key 限流（5 分钟 30 次），`/api/request-token` 仅对失败登录限流。压测分配不同 `X-Forwarded-For`（`TRUST_PROXY=1`）并额外单测 429 突发场景；Playwright 通过 `auth.setup.mjs` 复用 `storageState`。
- **k6 SSE 局限**：原生 `k6/http` 会缓冲至流结束（issue #746），因此 `perf/sse-bench.mjs` 采用零依赖 Node.js 开环发压测算流式 TTFT/ITL，`perf/k6/api-mixed.js`（固定 digest 的 `grafana/k6` 镜像）专测非流式混合 API（`constant-arrival-rate`）。

## 分阶段交付清单

1. **阶段 2（三栈隔离）**：`env/stacks/{dev,test,live}.conf`、`env/compose.mocks.yml`、`env/app.env.live.example`、`env/stacks/live/secrets.env.example`、改造 `_ckb_env.sh` 与全量 `env/bin/*` / `tests/e2e/*.sh` / `demo/seed.mjs` / CI。
2. **阶段 3（多模型与 TTFT）**：`services/mock-llm` 支持 `/v1/messages` 与 `/v1/models`、`CKB_MODEL_LABELS` 展示名、`ckb_llm_ttft_seconds` 直方图、`tests/e2e/51-anthropic-provider.test.mjs`。
3. **阶段 4（端到端压测）**：`services/mock-llm` `/__latency` 延迟模型、`perf/sse-bench.mjs`、`perf/k6/api-mixed.js`、`perf/report.mjs`、`env/bin/perf`、`perf/thresholds.json`、`.github/workflows/perf.yml`。
4. **阶段 5（Playwright E2E）**：`tests/browser/`、`env/bin/browser-e2e`、接入 CI。
5. **阶段 6（UI 提升）**：`GET /api/admin/model-stats` + `/settings/model-stats` 页面、白名单与模型选择器优化、工具调用记录汇总卡、36 个 locale 同步与 `zh-CN` 修复、seed 品牌定制与截图更新。
6. **阶段 7（企业语料）**：2 小时计时器到期后读取两份 reviewer 报告，按规则生成 `demo/corpus/abc-v1/`、`env/bin/seed --corpus=abc-v1`、`tests/e2e/70-corpus-isolation.test.mjs`。
7. **阶段 8–9（文档、总验证、合并与推送）**：更新 README / testing / environments / CHANGELOG / `all.patch`，全套验证记录至 `docs/handoffs/93-showcase-hardening.md`，合并 `main` 并推送后恢复 `dev` 栈并清理 worktree 挂载。
