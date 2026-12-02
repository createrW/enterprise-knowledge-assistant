# 端到端并发压测报告（Profile: `smoke`）

- **生成时间（UTC）**：2026-12-02T11:29:00.688Z
- **Git SHA**：`eef3170`
- **目标栈**：`test`（VM: 4 vCPU / 5142581248，Docker 29.5.2）
- **Mock 延迟模型**：TTFT 300±50 ms，20 分片 × 20 ms
- **限流隔离说明**：test 栈 `TRUST_PROXY=1`，压测为虚拟用户轮换不同 `X-Forwarded-For`；另设突发用例验证 429 + `Retry-After`。
- **最大可持续吞吐（错误率 ≤ 5% 且修正 TTFT p99 ≤ 5000 ms）**：**5 RPS**
- **跨部门泄露总计**：**0**

## 一、开环 SSE 阶梯压测（含 Coordinated Omission 修正口径）

| 目标 RPS | 实际 RPS | 请求数（成/败/丢弃） | 错误率 | TTFT p50（实际/修正 ms） | TTFT p95（实际/修正 ms） | TTFT p99（实际/修正 ms） | ITL p95 (ms) | E2E p99（修正 ms） | 泄露 |
|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 2 | 1.93 | 30 (30/0/0) | 0.00% | 400.79 / 402.66 | 491.94 / 491.73 | 616.49 / 619.72 | 35.22 | 1007.9 | 0 |
| 5 | 4.79 | 75 (75/0/0) | 0.00% | 382.08 / 383.3 | 500.32 / 499.67 | 748.49 / 747.63 | 47.27 | 1117.72 | 0 |

```mermaid
xychart-beta
  title "RPS vs 修正 TTFT (p50 / p95 / p99, ms)"
  x-axis "目标 RPS" [2, 5]
  y-axis "TTFT (ms)"
  line "p50" [402.66, 383.3]
  line "p95" [491.73, 499.67]
  line "p99" [619.72, 747.63]
```

## 二、零延迟系统开销基线（mock 延迟全 0）

- 目标 5 RPS，实际 5 RPS，成功 50/50，TTFT 修正 p50/p95/p99：**69.72 / 159.8 / 224.18 ms**，E2E 修正 p99：**234.01 ms**。

## 三、k6 混合接口压测（GET workspace / vector-search / query chat）

- 总请求数：**76**，失败率：**0.000%**，dropped_iterations：**0**
- 延迟分布：p50 **7.39 ms** · p95 **15.14 ms** · p99 **—**
- 断言校验：通过 152，失败 0

## 四、未知 API Key 突发限流验证

- 单源连续请求 35 次：触发 429 次数 **5**，首次 429 带 `Retry-After` 头：**true**（值：`300`）。

## 五、服务端 Prometheus 指标增量（`/metrics`）

- `ckb_http_requests_total` 增量：297
- `ckb_http_request_duration_seconds`（count / sum）：297 次 / 105.521 s
- `ckb_retrieval_duration_seconds`（count / sum）：186 次 / 1.338 s
- `ckb_db_busy_retries_total` 增量：0
- `ckb_rate_limited_total` 增量：5

## 六、局限与适用边界

- 使用确定性 mock 模型模拟流式推理延迟（未连接真实 GPU/云端推理并发队列）；
- 应用后端为单节点 SQLite + 进程内索引 worker（受单实例租约锁约束）；
- 压测结果反映“鉴权 + 限流 + LanceDB 向量检索 + SSE 转发 + 审计/指标”全链路开销与流式承载上限。
