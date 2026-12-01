# 企业知识库项目（CKB）工程调研与后续实施指导摘要

> **文档定位**：本摘要汇总整理了 **LLM/RAG 压测实践（主题 A）**、**Playwright 流式 React E2E（主题 B）**、**环境隔离与多模型协议（主题 C）** 及 **本仓库工程与 UI 审计（主题 D）** 四份专项调研报告。文档完整保留关键指标口径、协议细节、仓库文件路径及来源 URL，并面向下一阶段五大实施任务（**三栈隔离**、**多模型接入**、**SSE/k6 压测**、**Playwright 浏览器测试**、**UI 提升**）提炼直接指导结论与潜在风险。

---

## 一、实施总览：五大后续方向指导结论与潜在风险矩阵

| 实施方向 | 直接指导结论 | 核心潜在风险 | 关联主题 |
|---|---|---|---|
| **1. 三栈隔离** | 严格遵循 Compose `-p` > `COMPOSE_PROJECT_NAME` > `name:` > 目录名优先级；沿用 `eval/selftest/run.sh` 模式为独立测试/压测栈分配隔离项目名与独立端口（如 `13190`）并用后 `down -v`；跨栈复用的只读依赖或共享数据卷显式声明 `external: true`（不加前缀、不被 `down -v` 删除）；沿用 `env/bin/_ckb_env.sh` 的 `DOCKER_CONTEXT=colima-ckb` 与 `ckb_lock`（`flock`）防冲突，密钥写入使用 `600` 权限临时文件校验后原子 `mv`。 | 不同 worktree 挂载路径或项目名冲突导致重建覆盖主研发栈 `ckb`；`external: true` 卷误配 `driver` 字段报错；测试结束未清理导致端口/容器残留（`selftest` 见残留即退出策略需延续）；`demo/seed.mjs` 跨目标未校验白名单或误改非 `[ckb-demo-seed]` 账号；密钥/临时文件（`.generated/`、`env/.*.env.*`）遗漏 `.gitignore`。 | 主题 C.1<br>主题 D.3 |
| **2. 多模型接入** | `@anthropic-ai/sdk@0.39.0` 的 `ANTHROPIC_BASE_URL` 禁止带 `/v1` 后缀；严格按 Anthropic 6 段 SSE 事件序解析流式输出；Claude 4.6 必填 `max_tokens`（上限 `128K`）、`thinking` 满足 `max_tokens > budget_tokens`、`temperature` 与 `top_p` 互斥；OpenAI 兼容端开启 `stream_options: { include_usage: true }` 时须对末块 `choices: []` 判空；分离 `stream_timeout` 与总 `timeout` 并开启反代 `keep-alive`。 | 当前 `tests/e2e/50-models.test.mjs` 与 `services/mock-llm/` 仅覆盖 `generic-openai` 与 `litellm`，缺乏 Anthropic E2E；部分 OpenAI 后端拒收 `stream_options` 报 `400`；vLLM 不支持推理时传 `reasoning_effort` 易静默超时；Ollama 5m 卸载（`OLLAMA_KEEP_ALIVE`）或长 Prefill 引发首字超时；`model` 未对齐 `model_list` 报 `404`；`eval/thresholds/real.json` 真实模型评测尚未闭环。 | 主题 C.2–C.3<br>主题 D.1 |
| **3. SSE / k6 压测** | 依 vLLM / GenAI-Perf 口径拆分 Prefill（`TTFT`）与 Decode（`ITL`/`TPOT`）及 `E2E`，统计 `p50`/`p95`/`p99` 与达 SLO 的 `Goodput`；采用开环压测规避 Coordinated Omission；因 k6 原生 `k6/http` 缓冲至断连（#746），优先采用 **Node.js 开环压测器**（`fetch` 流 + `hrtime`）或自编译 **`xk6-sse`**；按 `TTFT p95 ≤ 800ms`（`p99 ≤ 1.5s`）、`TPOT ≤ 30-50ms`、错误率 `< 0.5%` 设 SLO，配合令牌桶、503 `Retry-After` 与三级降级策略。 | 继续使用闭环（VU）压测或 k6 `constant-arrival-rate` 未配足 `maxVUs` 引发 `dropped_iterations`，会漏计排队延迟致 `p99` 虚低；原生 `k6/http` 无法观测流式首字与 chunk 间隔；Node.js 压测端连接池过小或反代开启缓冲导致 TTFT/ITL 失真；Locust/LLMPerf 受 Python GIL 制约且不原生覆盖 RAG 全链路。 | 主题 A<br>主题 D.1 |
| **4. Playwright 浏览器测试** | 使用与 `@playwright/test` 严格对齐版本的 `mcr.microsoft.com/playwright` 镜像并加 `--ipc=host`；中文 UI 定位器优先 `getByRole()` → `getByLabel()` → `getByPlaceholder()` → `getByText()`，仅流式气泡/纯图标按钮使用 `getByTestId()`；通过 `auth.setup.ts` API 登录一次并保存 `storageState`（含 `indexedDB: true`）；流式断言禁用 `waitForTimeout()`，用 Web-First Assertions + `toPass()`/`expect.poll()`；CI 开 `retries: 2`、`trace: 'on-first-retry'` 并上传 `playwright-report/`。 | `upstream/anything-llm/frontend/` 目前仅有 lint/构建脚本，缺乏真实浏览器与移动端视口覆盖；镜像与 Runner 版本失配或缺失 `--ipc=host` 导致 Chromium 崩溃；大量使用 `data-testid` 掩盖无障碍缺陷；`storageState` JSON 未加 `.gitignore` 泄露凭证；重复 UI 登录触发接口限流；测试不可信页面未切换 `--user pwuser` + seccomp 沙箱。 | 主题 B<br>主题 D.1 |
| **5. UI 提升** | 修复 `AllowedModelsSelection/index.jsx` 过滤嵌入模型（如 `ckb-embed`）、失败时回滚复选框并收敛报错通道；强化 `WorkspaceModelPicker/index.jsx` 移动端适配、搜索与厂商标识并在气泡旁展示作答模型；增强 `ToolCallLogs/index.jsx` 检索、时间筛选、多行对比与导出；收口 `ThreadContainer`、`ThoughtContainer`、`ChatPromptSettings` 与越权提示的 `zh-CN` 本地化。 | 勾选取消默认模型被拒后界面未回滚且触发内联红字 + Toast 双重报错，导致前后端状态失步；移动端模型选择器 `return null` 造成功能不可达；硬编码英文标签与错误信息（如 `Workspace not found`）破坏企业交付一致性，且未统一中文化文案将直接影响 Playwright 语义定位器的稳定性。 | 主题 D.2 |

---

## 二、三栈隔离与工程基础设施护栏（来源：主题 C.1、主题 D.3）

### 2.1 Docker Compose 多环境隔离机制

1. **项目命名与容器标签优先级**
   - Docker Compose 项目名生效优先级为：**`-p` 参数 > `COMPOSE_PROJECT_NAME` 环境变量 > Compose 文件顶级 `name:` > 所在目录名**。
   - Compose 会自动为受管容器、网络和卷注入 `com.docker.compose.project` 标签，实现资源边界校验与清理隔离。
2. **现网堆栈与自测堆栈命名/端口规范**
   - **本地主研发/演示栈**：`env/compose.yml` 固定声明 `name: ckb`，端口严格收敛在 `127.0.0.1:13000-13009`。
   - **独立评测自测栈**：`eval/selftest/run.sh` 通过 `-p ckb-eval-selftest` 与独立端口 `13190` 与主栈隔离，并在测试结束后强制执行 `down -v` 清理容器、网络及非外部命名卷。
3. **跨栈共享卷规范**
   - 跨栈复用的卷（如预置依赖缓存、只读镜像产物卷）须在 Compose 中配置 `external: true`（可指定 `name:` 指向目标卷，**严禁同时配置 `driver`**）。
   - `external: true` 卷**不会**被自动追加项目名前缀，也**不会**被 `docker compose down -v` 删除，避免误删持久资产或重复安装依赖。

### 2.2 既有防误打护栏与并发安全机制

- **上下文锁定**：`env/bin/_ckb_env.sh`（`_ckb_env.sh`）在脚本进程内固定 `DOCKER_CONTEXT=colima-ckb`，防止操作误落到宿主机默认 Docker 引擎。
- **边界机械校验**：`env/bin/verify-isolation`（`verify-isolation`）负责校验 Colima VM 挂载目录边界与 `127.0.0.1:13000-13009` 端口白名单。
- **数据播种护栏**：`demo/seed.mjs` 默认限制白名单主机；面向非默认目标执行须显式传入 `--allow-target`，且脚本仅修改个人简介含 `[ckb-demo-seed]` 标记的账号，保护人工或业务账号不被覆盖。
- **进程互斥锁**：通过 `ckb_lock`（底层基于 `flock`）保证会改动应用栈状态的操作脚本互斥执行，避免并发启停或重置破坏状态。
- **自测前防残留检查**：`eval/selftest/run.sh`（`selftest`）启动前若检测到同名残留资源即直接退出报错，防止脏状态污染测试结论。
- **密钥生成与忽略规则**：
  - `env/bin/app-init`（`app-init`）以 `600` 权限写入临时文件，校验通过后再原子 `mv` 至目标路径，防止中途中断产生残缺密钥文件。
  - `.gitignore` 已明确忽略 `env/app.env`、`env/ckb.env`、`env/demo-keys.env`、`eval/selftest/.generated/`（`.generated/`）及临时文件模式 `env/.*.env.*`。

> **对「三栈隔离」后续实施的直接指导与潜在风险**：
> - **指导结论**：新增第三栈（如专用 **Playwright E2E 栈** 或 **SSE/k6 压测栈**）时，应复用 `eval/selftest/run.sh` 的工程范式——固定独立 `-p` 项目名（如 `ckb-pw-e2e` / `ckb-bench`）、显式注入独立端口段（避开 `13000-13009` 与 `13190`）、通过 `external: true` 仅复用 `ckb_upstream_nm_*` 等只读/共享依赖卷、执行前后强制校验零残留并 `down -v`，同时为新增环境生成的临时凭证/登录态沿用 `600` 权限原子写入及 `.gitignore` 规则。
> - **潜在风险**：若在多 worktree 下直接调用依赖相对挂载路径的 `env/bin/*` 且未锁定独立 `-p` 与端口，会导致 Docker Compose 重建共享 `ckb` 容器并篡改绑定目录；若压测/Playwright 栈使用同一套演示账号且未加互斥锁或独立存储卷，并发写入将引起 SQLite/LanceDB 状态竞态或登录会话互踢。

---

## 三、多模型协议接入与真实评测闭环（来源：主题 C.2–C.3、主题 D.1）

### 3.1 `@anthropic-ai/sdk` v0.39.0 与 Claude 4.6 协议实测细节

实测 `ckb_upstream_nm_server` 卷内安装的 `@anthropic-ai/sdk@0.39.0`（`index.js` / `core.js`）源码行为如下：

1. **Base URL 拼接规则**
   - SDK 自动读取 `ANTHROPIC_BASE_URL`（默认 `https://api.anthropic.com`）。
   - `buildURL` 会自动拼接 `/v1/messages` 与 `/v1/models`，因此配置自定义代理或自部署网关地址时**切勿包含 `/v1` 后缀**（否则会拼出 `/v1/v1/messages` 导致 404）。
2. **`POST /v1/messages` 流式 SSE 事件序列**
   ```text
   message_start       (空 content 数组，含 usage.input_tokens)
     └─► content_block_start  (含 index 与初始块结构)
           └─► content_block_delta  (text_delta / input_json_delta)  [循环 N 次]
                 └─► content_block_stop
                       └─► message_delta  (含 stop_reason、usage.output_tokens)
                             └─► message_stop
   ```
3. **`GET /v1/models` 响应结构**
   - 返回分页对象：`{ data: [{ type: "model", id, display_name, created_at, max_tokens, max_input_tokens, capabilities }], first_id, has_more, last_id }`。
4. **Claude 4.6 参数强约束**
   - `claude-sonnet-4-6` / `claude-opus-4-6` **必填 `max_tokens`**（上限 `128K`）。
   - 启用手动 `thinking` 模式时，必须满足 **`max_tokens > budget_tokens`**。
   - **`temperature` 与 `top_p` 互斥**（同时传入直接返回 `400`）。仓库现有实现 `upstream/anything-llm/server/utils/AiProviders/anthropic/index.js`（`anthropic/index.js`）已采取默认省略 `temperature` 的保护策略。

### 3.2 OpenAI 兼容自部署端点常见坑点与兼容性规范

| 风险点 | 协议 / 引擎细节 | 仓库现状与适配要求 |
|---|---|---|
| **流式 `usage` 统计与数组越界** | 流式响应获取 token 统计需传 `stream_options: { include_usage: true }`（vLLM 需启动参数 `--enable-force-include-usage`，LiteLLM 需配置 `always_include_stream_usage: true`）。开启后**末尾 chunk 的 `choices` 为空数组 `[]`**，`usage` 挂在根对象上。 | 未对 `choices` 判空直接取 `choices[0]` 会导致运行时越界崩溃；部分非标准 OpenAI 兼容后端会拒收 `stream_options` 并返回 `400`（见 `upstream/anything-llm/server/utils/AiProviders/genericOpenAi/index.js` 中的兼容处理）。 |
| **`model` 字段精确匹配** | 请求体 `model` 必须严格匹配自部署推理引擎实际加载的模型名，或与 LiteLLM `model_list` 中的声明一致（例如 `hosted_vllm/`、`ollama_chat/` 前缀）。 | 不匹配时服务端直接返回 `404`；动态模型白名单与路由转换需显式保留 provider 前缀与真实模型 ID 映射。 |
| **首字超时、连接复用与 `reasoning_effort`** | 长上下文 Prefill 阶段或 Ollama 默认 **5 分钟（5m）空闲卸载模型**（可通过环境变量 `OLLAMA_KEEP_ALIVE` 调整）极易引发首字等待超时；vLLM 在不支持推理强度的模型/版本上接收 `reasoning_effort` 参数易发生静默超时或异常挂起。 | 必须将 **首字/流间超时（`stream_timeout`）与总请求超时（`timeout`）拆开配置**；反向代理须开启 `keep-alive` 复用上游 TCP 连接；针对不支持推理强度的模型必须显式剥离 `reasoning_effort`。 |

### 3.3 当前仓库的多模型测试与评测缺口（主题 D.1）

- **Anthropic 等多 Provider E2E 缺失**：Anthropic 目前仅在 `upstream/anything-llm/server/__tests__/` 存在单元测试（如 `upstream/anything-llm/server/__tests__/utils/agents/aibitat/providers/helpers/anthropicTooled.test.js`、`upstream/anything-llm/server/__tests__/utils/AiProviders/reasoningEffort/requestBody.test.js`）；`tests/e2e/50-models.test.mjs` 与 `services/mock-llm/` 目前仅覆盖 `generic-openai` 与 `litellm`。
- **真实模型评测未闭环**：`eval/` 仅在 mock 自测环境跑通（输出报告位于 `eval/reports/mock-selftest-20261130T015255Z/report.md`），其中 `chat` 模式拒答率与 `ticket_lookup` 工具参数正确性均标记为不适用（N/A），尚缺真实 LLM 接入以及基于 `eval/thresholds/real.json` 的语义评测门槛验证。

> **对「多模型接入」后续实施的直接指导与潜在风险**：
> - **指导结论**：（1）在 `services/mock-llm/` 补齐 Anthropic `/v1/messages`（严格 6 段 SSE）与 `/v1/models` 模拟端点，并扩充 `tests/e2e/50-models.test.mjs` 验证 `ANTHROPIC_BASE_URL` 无 `/v1`、Claude 4.6 参数约束与 `stream_options` 降级逻辑；（2）为所有 OpenAI 兼容网关统一封装「`choices` 空数组保护 + 按需剥离 `stream_options`/`reasoning_effort` + `stream_timeout`/`timeout` 分离」；（3）接入真实模型完成 `eval/thresholds/real.json` 语义评测，补齐 `chat` 拒答与 `ticket_lookup` 参数校验。
> - **潜在风险**：网关或代理若自动附带 `/v1` 会使 Anthropic SDK 全部请求 404；自部署端未区分 `stream_timeout` 与总 `timeout` 会在长文档 RAG Prefill 或 Ollama 冷启动加载时误中断流；缺乏真实模型 E2E 时，工具调用（`input_json_delta`）与思考块（`thinking`）的流式解析退化无法在 CI 中被及时捕获。

---

## 四、SSE / k6 压测工程实践与企业级 SLO 治理（来源：主题 A、主题 D.1）

### 4.1 LLM / RAG 流式核心指标体系（依 vLLM / GenAI-Perf 口径）

流式推理按阶段拆分为 **Prefill** 与 **Decode**，配合 RAG 前置检索形成全链路延迟模型：

- **TTFT（Time to First Token）**：从请求发出到收到首个有效输出 token 的耗时，包含系统排队与 Prefill 计算时间。
- **ITL / TPOT**：
  - **ITL（Inter-Token Latency）**：相邻两个流式 chunk 到达的时间间隔（反映输出流畅度与卡顿抖动）。
  - **TPOT（Time Per Output Token）**：每输出 token 均摊生成耗时，计算公式为：
    $$\text{TPOT} = \frac{\text{E2E} - \text{TTFT}}{\text{输出 tokens} - 1}$$
- **E2E（End-to-End Latency）**：至最后一个 token 接收完毕的总耗时（在 RAG 场景下包含文档检索与重排 Rerank 耗时）。
- **分布与吞吐统计口径**：
  - **分布必看 `p50` / `p95` / `p99`，严禁使用均值**掩盖长尾抖动。
  - **吞吐指标**观察 **`RPS`**（Requests Per Second）与 **`tokens/s`**；仅将**满足既定 SLO 约束的有效吞吐**定义为 **Goodput**。

### 4.2 开环 / 闭环压测模型与协同遗漏（Coordinated Omission）

- **闭环模型（VU，Virtual Users）**：固定并发虚拟用户数，每个 VU 必须等待前一次响应完成后再发起下一次请求；当后端变慢时，压测端会自动降速。
- **开环模型（Open-Loop）**：按恒定速率或泊松（Poisson）到达率注入请求，不等待前序请求是否结束。
- **Coordinated Omission（协同遗漏）**：Gil Tene 指出，闭环压测在服务端发生停顿或队列积压时会暂停发压，漏计本应进入队列等待的请求耗时，从而导致 **测出的 `p99` 严重虚低（失真）**。
- **工程修正方法**：
  1. **直接采用开环发压**：使用 `wrk2` 按计划时间轴打点计时；或使用 k6 的 `constant-arrival-rate` 执行器，并**配足 `maxVUs`** 防止因 VU 耗尽产生 `dropped_iterations`。
  2. **直方图回填修正**：在数据统计侧使用 `HdrHistogram` 的 `recordValueWithExpectedInterval` 方法按预期发送间隔回填缺失样本。

### 4.3 k6 SSE 瓶颈与主流压测工具对比

| 工具 / 方案 | 流式 SSE 能力与协议支持 | 并发与架构限制 | 适用场景与在本项目中的取舍建议 |
|---|---|---|---|
| **k6 原生 `k6/http`** | 原生存在 **issue #746** 缺陷：响应体会一直缓冲直至连接断开，**无法统计流式 TTFT / ITL** | Go 运行时支持高并发及 `constant-arrival-rate` | **不可直接用于 SSE 压测**，仅适合非流式控制面接口压测 |
| **k6 + `xk6-sse` 扩展** | 支持逐事件读取 SSE 流，可自定义计算首事件与 chunk 间隔 | 须维护自编译定制版 `k6` 二进制（`xk6` 构建） | 若团队标准化采用 k6 生态与统一输出管道，需构建容器化的 `xk6-sse` 镜像 |
| **Node.js 开环压测器** | 原生 `fetch` 流逐块读取 + `hrtime` 高精度计时直算 TTFT / ITL | **无 Python GIL 制约**；须显式调大 HTTP 连接池并禁用代理缓冲 | **最契合本项目零额外二进制门槛**：可复用于 `tests/` 现有 `.mjs` 基建与 SSE 解析逻辑 |
| **GenAI-Perf / AIPerf** | NVIDIA 专用大模型基准工具，支持 ZeroMQ 多进程与泊松发压 | **不支持测量 RAG 全链路（检索/重排/鉴权/DB）** | 仅适合独立评估底层 vLLM / NIM 推理引擎纯吞吐基线 |
| **LLMPerf** | 支持跨多家商业/开源 LLM API 横向对比 | 高并发场景下受 Python 运行时开销限制 | 适合小规模多模型功能/延迟摸底，不宜做高 QPS 压测 |
| **Locust** | 易于编排多步登录、上传、对话等复杂 RAG 业务流 | **无原生 SSE 指标体系**，且受 Python GIL 单核吞吐制约 | 不适合精准测毫秒级 TTFT / ITL |

### 4.4 企业级 RAG 典型 SLO 与限流退化策略

- **典型交互类 SLO 目标**：
  - **首字延迟**：`TTFT p95 ≤ 800ms`，`p99 ≤ 1.5s`
  - **生成速度**：`TPOT ≤ 30-50ms`
  - **可靠性**：请求错误率 `< 0.5%`
- **限流与过载降级设计**：
  - **并发与队列保护**：按租户/维度实施 **RPM / TPM 令牌桶**限流，配合公平队列防止单用户长上下文请求挤兑显存 **KV-Cache**。
  - **背压显式拒绝**：队列满载时快速失败，返回 HTTP **`503`** 并携带 **`Retry-After`** 响应头。
  - **三级优雅降级链路**：**① 停用重排（Rerank）** → **② 自动切换小尺寸轻量模型** → **③ 回退直出 FAQ 高置信度检索结果**。

### 4.5 本仓库压测与并发覆盖现状（主题 D.1）

- `tests/e2e/` 整体为**串行执行**；仅 `tests/e2e/60-mcp-credentials.test.mjs` 包含双用户并发工具调用验证、`tests/e2e/15-observability.test.mjs` 验证基础计数器递增。
- **完全缺少**高并发 RAG 检索、异步索引队列积压压测，以及对 `P95`/`P99` 延迟门槛的自动化门禁校验。

> **对「SSE/k6 压测」后续实施的直接指导与潜在风险**：
> - **指导结论**：（1）围绕 `TTFT p95 ≤ 800ms`（`p99 ≤ 1.5s`）、`TPOT ≤ 30-50ms` 与错误率 `< 0.5%` 建立 CKB 压测验收基准，优先计算达标 `Goodput`；（2）在 Node.js 原生 `fetch` + `hrtime` 开环脚本与容器化自编译 `xk6-sse` 之间择一（或 Node.js 开环脚本先行快速落地），严格禁用闭环等待并监控 `dropped_iterations`；（3）压测链路须覆盖完整 RAG（鉴权 + LanceDB 检索 + 流式生成 + `X-Request-Id` 观测）。
> - **潜在风险**：若直接在现有 `k6/http` 上测对话接口会因 #746 缓冲现象将 `TTFT` 误测为 `E2E`；若压测经由开启缓冲的反向代理或未调大连接池，会导致本地并发排队被误判为服务端延迟；开启高并发压测前若未接入 RPM/TPM 公平队列及 503 `Retry-After` 背压，易打穿单实例容器内存限制（当前 `anythingllm` 默认上限 `2g`）或挤兑上游 KV-Cache。

---

## 五、Playwright 浏览器测试方案（来源：主题 B、主题 D.1）

### 5.1 本仓库前端测试缺口（主题 D.1）

- `upstream/anything-llm/frontend/package.json` 仅配置了 lint 与构建脚本，**完全缺少组件单元测试及 Playwright 等真实浏览器端到端回归**。
- 现有 `tests/e2e/` 仅停留在 HTTP / SSE / WS 协议接口层；`docs/validation/ui/` 依赖人工脚本采图验证，且**尚未覆盖移动端视口**。

### 5.2 容器化执行规范（Docker 官方镜像）

- **版本严格锁定**：`mcr.microsoft.com/playwright` 镜像标签必须与项目 `package.json` 中的 `@playwright/test` 版本**严格一一对应**，防止内置 Chromium/Firefox/WebKit 二进制版本不匹配报错。
- **共享内存与沙箱配置**：
  - 容器启动**必须附加 `--ipc=host`**，防止 Chromium 因默认 `/dev/shm`（64MB）不足崩溃。
  - 运行受信任内部应用的 E2E 测试可使用 `root`；若访问或测试不可信外部站点，须以 **`--user pwuser` 配合 `seccomp`** 配置文件启用浏览器沙箱。

### 5.3 中文 UI 定位器策略与无障碍原则

- **定位器选用优先级**：
  1. `getByRole()` + 中文可访问名称（如 `getByRole('button', { name: '发送' })`）
  2. `getByLabel()`
  3. `getByPlaceholder()`
  4. `getByText()`
- **`getByTestId()` 使用边界**：**仅在**元素缺失语义角色与稳定可见文本，或属于**流式动态容器（如消息气泡、纯图标操作按钮）**时补充 `data-testid` 并调用 `getByTestId()`，避免滥用 `testId` 掩盖按钮缺少 `aria-label` 等无障碍（a11y）问题。

### 5.4 `auth.setup` 与 `storageState` 登录态复用

- **项目依赖编排**：在 `playwright.config.ts` 中配置前置 `setup` 项目（`testMatch: /.*\.setup\.ts/`），业务测试项目声明 `dependencies: ['setup']` 统一复用认证快照。
- **单次登录与持久范围**：`auth.setup.ts` 仅执行一次登录（**优先调用登录 API**，避开 UI 登录耗时并规避登录接口限流），通过 `context().storageState({ path })` 导出认证态（若前端依赖 IndexedDB 存储会话，须显式加 **`indexedDB: true`**）。
- **安全隔离**：生成的 `storageState` JSON 文件包含会话令牌/Cookie，**必须加入 `.gitignore`** 防止误提交。

### 5.5 流式输出 / SSE 抗 Flaky 断言模式

- **严禁硬编码等待**：全面禁用 `waitForTimeout()`。
- **Web-First Assertions 自动重试链路**：
  - 提交提问后：断言发送按钮状态 **`toBeDisabled()`**（流式锁定中）。
  - 流式增量阶段：对消息气泡断言 **`toContainText()`**（等待增量文本到达）。
  - 输出结束后：断言发送按钮恢复 **`toBeEnabled()`**。
- **复合条件与非 DOM 轮询**：多个关联 UI 状态联动验证使用 **`toPass()`** 重试块；校验接口审计记录或计数等非 DOM 状态使用 **`expect.poll()`**。
- **CI 确定性 Mock**：在无真实/外部 LLM 环境的 CI 流水线中，优先利用 `page.route()` 拦截 SSE 接口返回可控流式分片。

### 5.6 GitHub Actions CI 集成与诊断产物

- **核心配置项**：
  - `retries: process.env.CI ? 2 : 0`
  - `reporter: 'html'`
  - `use` 块开启 `trace: 'on-first-retry'` 与 `screenshot: 'only-on-failure'`
- **报告上传规范**：使用 `actions/upload-artifact@v4`，条件设置为 `if: ${{ !cancelled() }}`，确保用例失败时依然完整上传 `playwright-report/`；研发人员下载后在本地执行 `npx playwright show-report` 进行 Trace 回溯。

> **对「Playwright 浏览器测试」后续实施的直接指导与潜在风险**：
> - **指导结论**：在隔离测试栈上以与 `@playwright/test` 版本一致的 `mcr.microsoft.com/playwright`（`--ipc=host`）承载端到端套件；采用 `auth.setup.ts` API 登录规避 CKB 现有速率限制（`16-rate-limit-cors-audit.test.mjs`）；以中文语义定位器为主、仅针对流式气泡与 `WorkspaceModelPicker` 等动态容器少量补充 `data-testid`；同步纳入桌面端与移动端视口用例，替代 `docs/validation/ui/` 的人工截图脚本。
> - **潜在风险**：现有页面残留多处英文硬编码（见第六章），若在本地化补齐前直接用中文文案写 `getByRole`/`getByText` 断言，会导致后续修 UI 文案时测试大面积脆性失败；若未将 `storageState` JSON 加入 `.gitignore` 或在无隔离环境下共享测试账号，将引发凭据泄露或并发测试会话相互覆盖。

---

## 六、UI/UX 与 zh-CN 本地化提升及工程基线盘点（来源：主题 D）

### 6.1 UI/UX 缺陷与 zh-CN 本地化改造清单（主题 D.2）

| 模块 / 问题类别 | 仓库文件路径 | 关联验证截图 / 用例 | 现状问题与具体缺陷 | 建议改造方向 |
|---|---|---|---|---|
| **模型白名单编辑体验弱** | `upstream/anything-llm/frontend/src/pages/WorkspaceSettings/ChatSettings/AllowedModelsSelection/index.jsx` | `u12-1`、`u12-2` | 使用原生复选框；未过滤嵌入模型（如 **`ckb-embed`** 混入可选列表）；每次勾选立即自动保存；取消默认模型被拒后**同时触发内联红字与 Toast 双重报错**，且**本地勾选状态未回滚**导致界面显示与服务端实际配置失步。 | 过滤非对话/嵌入模型；改用统一表单组件；被拒时强制回滚本地选中态并收敛为单通道错误提示（或改为显式「保存」提交）。 |
| **聊天模型选择器适配与存在感不足** | `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/WorkspaceModelPicker/index.jsx` | `u12-3`、`u16-5` | 移动端视口直接 **`return null`** 导致完全不可切换；桌面端左上角胶囊样式过于隐蔽，缺少模型搜索框与服务商图标；**回答气泡旁未直观标注实际作答模型**。 | 补齐移动端响应式选择器；桌面端增加搜索与服务商图标；在 AI 回复气泡元信息处显式展示实际作答模型名称并配 `data-testid` 便于 E2E 断言。 |
| **工具调用审计功能单薄** | `upstream/anything-llm/frontend/src/pages/ToolCallLogs/index.jsx` | `u15-15`、`u15-16` | 筛选控件使用原生 `<select>`；缺少关键字搜索、时间范围筛选、多行记录对比及 **CSV / JSON 导出**能力。 | 替换为统一筛选组件，增加关键字/时间区间过滤、多行展开对比视图及 CSV/JSON 审计日志导出功能。 |
| **zh-CN 本地化遗漏（线程列表）** | `upstream/anything-llm/frontend/src/components/Sidebar/ActiveWorkspaces/ThreadContainer/index.jsx` | `u12-1`、`u15-1` | 硬编码英文 `*New Thread`、`New Thread`、`Starting Thread...`。 | 迁移至 `i18n` 中文资源键（如「新对话」「新建对话」「正在创建对话...」）。 |
| **zh-CN 本地化遗漏（思考过程）** | `upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/ThoughtContainer/index.jsx` | `u15-1` | 硬编码英文 `Thought for ...`。 | 接入本地化模板（如「已思考 ... 秒」），统一补充可访问性标签。 |
| **zh-CN 本地化遗漏（提示词设置）** | `upstream/anything-llm/frontend/src/pages/WorkspaceSettings/ChatSettings/ChatPromptSettings/index.jsx` | `u12-1` | 占位/说明文案保留英文 `You can insert...`。 | 完整翻译为简体中文说明文本。 |
| **zh-CN 本地化遗漏（越权报错）** | 工作区权限校验交互链路 | `u16-12` | 跨部门越权访问提示仍为英文 `Workspace not found`。 | 统一映射为中文越权/未找到提示并保留语义稳定性。 |

> **UI 提升与 Playwright 推进协同建议**：建议按「**先修复状态失步与本地化文案 + 补齐动态元素语义/`data-testid` → 再编写 Playwright 稳定断言**」的顺序实施，防止 UI 文案翻新和组件替换导致 E2E 脚本返工。

### 6.2 现有工程化质量基建与核心技术亮点（主题 D.3）

在推进上述改进时，必须严格守住并沿用项目已落地的工程安全与质量基建：

1. **企业级多租户隔离与上游安全修复**
   - 基于 AnythingLLM **`b0144700`** 二次开发 **283 个文件（`+40,712 / -1,719` 行、9 个数据库迁移）**。
   - 独立导出可合入上游的 **`patches/0001-user-scoped-api-keys.patch`** 修复 API Key 跨部门越权漏洞。
   - 落地**检索前鉴权**、**LanceDB 部门命名空间隔离**，以及覆盖 **`/v1` 全路由访问分级**的自动化盘点（`upstream/anything-llm/server/__tests__/endpoints/api/routeAccessInventory.test.js`），完整覆盖 **27 行权限矩阵** 与 **19 项安全威胁**。
2. **高可靠异步索引引擎与故障恢复**
   - 实现持久化索引任务表、指数退避重试、瞬时/永久错误分类、单实例租约锁及数据库迁移前快照。
   - 故障恢复能力经 `tests/e2e/restart-recovery.sh`、`tests/e2e/lease-conflict.sh`、`tests/e2e/backup-restore.sh` 实测验证重启续传与零脏数据。
3. **Agent 安全治理与全链路可观测**
   - MCP 每用户凭证绑定服务端 URL 加密隔离；高危写操作在 Web 端强制触发 **`alertdialog`** 人工审批并配 **`useInFlightGuard`** 防止重复提交。
   - 统一 Web / API / CLI 三端请求的 **`X-Request-Id`** 透传与关联审计日志（压测和 E2E 排查应直接利用该字段串联上下游日志）。
4. **量化质量基建规模**
   - **3,398 项 Jest 单元测试**（项目新增 **64 个测试文件**）。
   - **146 项零依赖 E2E 测试**。
   - 4 作业 GitHub Actions CI（**`.github/workflows/ci.yml`**）。
   - **56 题版本化评测框架（`eval/`）**，保证系统行为变更可量化、可复现。

---

## 七、来源 URL 与仓库关键路径全量索引

### 7.1 外部权威参考来源（共 21 条）

- **主题 A — LLM / RAG 压测实践（6 条）**
  - vLLM Benchmarking：<https://docs.vllm.ai/en/latest/benchmarking/>
  - AIPerf：<https://github.com/ai-dynamo/aiperf>
  - LLMPerf：<https://github.com/ray-project/llmperf>
  - k6 Open and Closed Models：<https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-and-closed/>
  - wrk2：<https://github.com/giltene/wrk2>
  - xk6-sse：<https://github.com/phymbert/xk6-sse>
- **主题 B — Playwright 流式 React E2E（8 条）**
  - Docker：<https://playwright.dev/docs/docker>
  - Locators：<https://playwright.dev/docs/locators>
  - Authentication (`auth.setup` / `storageState`)：<https://playwright.dev/docs/auth>
  - Test Assertions：<https://playwright.dev/docs/test-assertions>
  - Best Practices：<https://playwright.dev/docs/best-practices>
  - CI Intro：<https://playwright.dev/docs/ci-intro>
  - Trace Viewer：<https://playwright.dev/docs/trace-viewer>
  - Test Use Options：<https://playwright.dev/docs/test-use-options>
- **主题 C — 环境隔离与多模型协议（7 条）**
  - Docker Compose Project Name：<https://docs.docker.com/compose/how-tos/project-name/>
  - Docker Compose Volumes：<https://docs.docker.com/reference/compose-file/volumes/>
  - Anthropic TypeScript SDK：<https://github.com/anthropics/anthropic-sdk-typescript>
  - Claude API Messages Streaming：<https://platform.claude.com/docs/en/api/messages-streaming>
  - Claude API Models List：<https://platform.claude.com/docs/en/api/models-list>
  - vLLM OpenAI Compatible Server：<https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html>
  - LiteLLM Docs：<https://docs.litellm.ai/docs/>

### 7.2 仓库关键路径索引

- **环境隔离与数据播种**：`env/compose.yml`、`env/bin/_ckb_env.sh`、 `env/bin/verify-isolation`、`env/bin/app-init`、`demo/seed.mjs`、`.gitignore`（`env/app.env`、`env/ckb.env`、`env/demo-keys.env`、`eval/selftest/.generated/`、`env/.*.env.*`）
- **评测体系与自测隔离**：`eval/`、`eval/selftest/run.sh`、`eval/reports/mock-selftest-20261130T015255Z/report.md`、`eval/thresholds/real.json`
- **多模型适配器与单测**：`upstream/anything-llm/server/utils/AiProviders/anthropic/index.js`、`upstream/anything-llm/server/utils/AiProviders/genericOpenAi/index.js`、`services/mock-llm/`、`upstream/anything-llm/server/__tests__/utils/agents/aibitat/providers/helpers/anthropicTooled.test.js`、`upstream/anything-llm/server/__tests__/utils/AiProviders/reasoningEffort/requestBody.test.js`、`upstream/anything-llm/server/__tests__/endpoints/api/routeAccessInventory.test.js`
- **端到端测试、恢复脚本与 CI**：`tests/e2e/`、`tests/e2e/15-observability.test.mjs`、`tests/e2e/50-models.test.mjs`、`tests/e2e/60-mcp-credentials.test.mjs`、`tests/e2e/restart-recovery.sh`、`tests/e2e/lease-conflict.sh`、`tests/e2e/backup-restore.sh`、`.github/workflows/ci.yml`、`patches/0001-user-scoped-api-keys.patch`
- **前端工程与 UI 待改组件**：`upstream/anything-llm/frontend/`、`upstream/anything-llm/frontend/package.json`、`docs/validation/ui/`、`upstream/anything-llm/frontend/src/pages/WorkspaceSettings/ChatSettings/AllowedModelsSelection/index.jsx`、`upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/WorkspaceModelPicker/index.jsx`、`upstream/anything-llm/frontend/src/pages/ToolCallLogs/index.jsx`、`upstream/anything-llm/frontend/src/components/Sidebar/ActiveWorkspaces/ThreadContainer/index.jsx`、`upstream/anything-llm/frontend/src/components/WorkspaceChat/ChatContainer/ChatHistory/ThoughtContainer/index.jsx`、`upstream/anything-llm/frontend/src/pages/WorkspaceSettings/ChatSettings/ChatPromptSettings/index.jsx`