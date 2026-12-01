// 汇总压测阶段产物并生成 report.md（含表格与 Mermaid xychart）、summary.json 与 env.json。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      opts[key] = argv[++i];
    }
  }
  return opts;
}

/** 解析 Prometheus 文本中指定指标的样本总和（用于计算压测前后增量）。 */
export function sumMetric(text, name) {
  let sum = 0;
  for (const line of String(text || "").split("\n")) {
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith(`${name}{`) || line.startsWith(`${name} `)) {
      const val = Number(line.slice(line.lastIndexOf(" ") + 1));
      if (Number.isFinite(val)) sum += val;
    }
  }
  return sum;
}

function fmt(n, suffix = "") {
  return n === null || n === undefined ? "—" : `${n}${suffix}`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = opts["out-dir"];
  if (!outDir) throw new Error("缺少 --out-dir");
  mkdirSync(outDir, { recursive: true });

  const envInfo = JSON.parse(readFileSync(opts["env-json"], "utf8"));
  const sseRuns = JSON.parse(readFileSync(opts["sse-json"], "utf8"));
  const zeroRun = opts["zero-json"] ? JSON.parse(readFileSync(opts["zero-json"], "utf8")) : null;
  const k6Summary = opts["k6-json"] ? JSON.parse(readFileSync(opts["k6-json"], "utf8")) : null;
  const burst = opts["burst-json"] ? JSON.parse(readFileSync(opts["burst-json"], "utf8")) : null;
  const preMetrics = readFileSync(opts["pre-metrics"], "utf8");
  const postMetrics = readFileSync(opts["post-metrics"], "utf8");

  const metricDeltas = {
    httpRequestsDelta: Math.round(sumMetric(postMetrics, "ckb_http_requests_total") - sumMetric(preMetrics, "ckb_http_requests_total")),
    httpDurationCountDelta: Math.round(sumMetric(postMetrics, "ckb_http_request_duration_seconds_count") - sumMetric(preMetrics, "ckb_http_request_duration_seconds_count")),
    httpDurationSumDeltaS: Number((sumMetric(postMetrics, "ckb_http_request_duration_seconds_sum") - sumMetric(preMetrics, "ckb_http_request_duration_seconds_sum")).toFixed(3)),
    retrievalCountDelta: Math.round(sumMetric(postMetrics, "ckb_retrieval_duration_seconds_count") - sumMetric(preMetrics, "ckb_retrieval_duration_seconds_count")),
    retrievalSumDeltaS: Number((sumMetric(postMetrics, "ckb_retrieval_duration_seconds_sum") - sumMetric(preMetrics, "ckb_retrieval_duration_seconds_sum")).toFixed(3)),
    dbBusyRetriesDelta: Math.round(sumMetric(postMetrics, "ckb_db_busy_retries_total") - sumMetric(preMetrics, "ckb_db_busy_retries_total")),
    rateLimitedDelta: Math.round(sumMetric(postMetrics, "ckb_rate_limited_total") - sumMetric(preMetrics, "ckb_rate_limited_total")),
  };

  const totalLeaks = sseRuns.reduce((acc, r) => acc + (r.leaks || 0), 0) + (zeroRun?.leaks || 0);
  const sustainable = sseRuns.filter((r) => r.errorRate <= 0.05 && (r.ttftCorrected?.p99 ?? 999999) <= 5000);
  const maxSustainableRps = sustainable.length ? Math.max(...sustainable.map((r) => r.rpsTarget)) : 0;

  const summary = {
    profile: envInfo.profile,
    generatedAt: new Date().toISOString(),
    maxSustainableRps,
    totalLeaks,
    zeroLatencyBaseline: zeroRun,
    sseLadder: sseRuns,
    k6Mixed: k6Summary
      ? {
          httpReqs: k6Summary.metrics?.http_reqs?.values?.count ?? 0,
          failedRate: k6Summary.metrics?.http_req_failed?.values?.rate ?? 0,
          droppedIterations: k6Summary.metrics?.dropped_iterations?.values?.count ?? 0,
          p50Ms: k6Summary.metrics?.http_req_duration?.values?.med ?? null,
          p95Ms: k6Summary.metrics?.http_req_duration?.values?.["p(95)"] ?? null,
          p99Ms: k6Summary.metrics?.http_req_duration?.values?.["p(99)"] ?? null,
          checksPasses: k6Summary.metrics?.checks?.values?.passes ?? 0,
          checksFails: k6Summary.metrics?.checks?.values?.fails ?? 0,
        }
      : null,
    rateLimitBurst: burst,
    serverMetricDeltas: metricDeltas,
  };

  writeFileSync(path.join(outDir, "env.json"), `${JSON.stringify(envInfo, null, 2)}\n`, "utf8");
  writeFileSync(path.join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");

  const xLabels = sseRuns.map((r) => String(r.rpsTarget)).join(", ");
  const p50Series = sseRuns.map((r) => r.ttftCorrected?.p50 ?? 0).join(", ");
  const p95Series = sseRuns.map((r) => r.ttftCorrected?.p95 ?? 0).join(", ");
  const p99Series = sseRuns.map((r) => r.ttftCorrected?.p99 ?? 0).join(", ");

  const lines = [
    `# 端到端并发压测报告（Profile: \`${envInfo.profile}\`）`,
    "",
    `- **生成时间（UTC）**：${summary.generatedAt}`,
    `- **Git SHA**：\`${envInfo.gitSha}\``,
    `- **目标栈**：\`${envInfo.stack}\`（VM: ${envInfo.vmCpus} vCPU / ${envInfo.vmMemory}，Docker ${envInfo.dockerVersion}）`,
    `- **Mock 延迟模型**：TTFT ${envInfo.latencyModel.ttftMs}±${envInfo.latencyModel.ttftJitterMs} ms，${envInfo.latencyModel.chunks} 分片 × ${envInfo.latencyModel.chunkIntervalMs} ms`,
    `- **限流隔离说明**：test 栈 \`TRUST_PROXY=1\`，压测为虚拟用户轮换不同 \`X-Forwarded-For\`；另设突发用例验证 429 + \`Retry-After\`。`,
    `- **最大可持续吞吐（错误率 ≤ 5% 且修正 TTFT p99 ≤ 5000 ms）**：**${maxSustainableRps} RPS**`,
    `- **跨部门泄露总计**：**${totalLeaks}**`,
    "",
    "## 一、开环 SSE 阶梯压测（含 Coordinated Omission 修正口径）",
    "",
    "| 目标 RPS | 实际 RPS | 请求数（成/败/丢弃） | 错误率 | TTFT p50（实际/修正 ms） | TTFT p95（实际/修正 ms） | TTFT p99（实际/修正 ms） | ITL p95 (ms) | E2E p99（修正 ms） | 泄露 |",
    "|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|",
    ...sseRuns.map(
      (r) =>
        `| ${r.rpsTarget} | ${r.actualRps} | ${r.scheduled} (${r.succeeded}/${r.failed}/${r.dropped}) | ${(r.errorRate * 100).toFixed(2)}% | ${fmt(r.ttftActual.p50)} / ${fmt(r.ttftCorrected.p50)} | ${fmt(r.ttftActual.p95)} / ${fmt(r.ttftCorrected.p95)} | ${fmt(r.ttftActual.p99)} / ${fmt(r.ttftCorrected.p99)} | ${fmt(r.itl.p95)} | ${fmt(r.e2eCorrected.p99)} | ${r.leaks} |`
    ),
    "",
    "```mermaid",
    "xychart-beta",
    `  title "RPS vs 修正 TTFT (p50 / p95 / p99, ms)"`,
    `  x-axis "目标 RPS" [${xLabels}]`,
    `  y-axis "TTFT (ms)"`,
    `  line "p50" [${p50Series}]`,
    `  line "p95" [${p95Series}]`,
    `  line "p99" [${p99Series}]`,
    "```",
    "",
  ];

  if (zeroRun) {
    lines.push(
      "## 二、零延迟系统开销基线（mock 延迟全 0）",
      "",
      `- 目标 ${zeroRun.rpsTarget} RPS，实际 ${zeroRun.actualRps} RPS，成功 ${zeroRun.succeeded}/${zeroRun.scheduled}，TTFT 修正 p50/p95/p99：**${fmt(zeroRun.ttftCorrected.p50)} / ${fmt(zeroRun.ttftCorrected.p95)} / ${fmt(zeroRun.ttftCorrected.p99)} ms**，E2E 修正 p99：**${fmt(zeroRun.e2eCorrected.p99)} ms**。`,
      ""
    );
  }

  if (summary.k6Mixed) {
    const k = summary.k6Mixed;
    lines.push(
      "## 三、k6 混合接口压测（GET workspace / vector-search / query chat）",
      "",
      `- 总请求数：**${k.httpReqs}**，失败率：**${(k.failedRate * 100).toFixed(3)}%**，dropped_iterations：**${k.droppedIterations}**`,
      `- 延迟分布：p50 **${fmt(k.p50Ms?.toFixed?.(2) ?? k.p50Ms, " ms")}** · p95 **${fmt(k.p95Ms?.toFixed?.(2) ?? k.p95Ms, " ms")}** · p99 **${fmt(k.p99Ms?.toFixed?.(2) ?? k.p99Ms, " ms")}**`,
      `- 断言校验：通过 ${k.checksPasses}，失败 ${k.checksFails}`,
      ""
    );
  }

  if (burst) {
    lines.push(
      "## 四、未知 API Key 突发限流验证",
      "",
      `- 单源连续请求 ${burst.attempts} 次：触发 429 次数 **${burst.rateLimited429}**，首次 429 带 \`Retry-After\` 头：**${burst.hasRetryAfter}**（值：\`${burst.retryAfterValue}\`）。`,
      ""
    );
  }

  lines.push(
    "## 五、服务端 Prometheus 指标增量（`/metrics`）",
    "",
    `- \`ckb_http_requests_total\` 增量：${metricDeltas.httpRequestsDelta}`,
    `- \`ckb_http_request_duration_seconds\`（count / sum）：${metricDeltas.httpDurationCountDelta} 次 / ${metricDeltas.httpDurationSumDeltaS} s`,
    `- \`ckb_retrieval_duration_seconds\`（count / sum）：${metricDeltas.retrievalCountDelta} 次 / ${metricDeltas.retrievalSumDeltaS} s`,
    `- \`ckb_db_busy_retries_total\` 增量：${metricDeltas.dbBusyRetriesDelta}`,
    `- \`ckb_rate_limited_total\` 增量：${metricDeltas.rateLimitedDelta}`,
    "",
    "## 六、局限与适用边界",
    "",
    "- 使用确定性 mock 模型模拟流式推理延迟（未连接真实 GPU/云端推理并发队列）；",
    "- 应用后端为单节点 SQLite + 进程内索引 worker（受单实例租约锁约束）；",
    "- 压测结果反映“鉴权 + 限流 + LanceDB 向量检索 + SSE 转发 + 审计/指标”全链路开销与流式承载上限。",
    ""
  );

  writeFileSync(path.join(outDir, "report.md"), lines.join("\n"), "utf8");
  console.log(`已生成压测报告：${path.join(outDir, "report.md")}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main();
}
