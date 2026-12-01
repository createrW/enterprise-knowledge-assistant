import { test } from "node:test";
import assert from "node:assert/strict";
import { percentile, summarizeLatency } from "./sse-bench.mjs";
import { sumMetric } from "./report.mjs";

test("percentile 与 summarizeLatency 计算 p50/p95/p99", () => {
  const values = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(values, 50), 50);
  assert.equal(percentile(values, 95), 95);
  assert.equal(percentile(values, 99), 99);
  const summary = summarizeLatency(values);
  assert.equal(summary.count, 100);
  assert.equal(summary.min, 1);
  assert.equal(summary.max, 100);
  assert.equal(summary.p95, 95);
  assert.equal(summarizeLatency([]).count, 0);
  assert.equal(summarizeLatency([]).p99, null);
});

test("sumMetric 按指标名称对多标签序列求和", () => {
  const sample = [
    "# HELP ckb_http_requests_total total",
    "# TYPE ckb_http_requests_total counter",
    'ckb_http_requests_total{method="GET",route="/api/v1/workspace/:slug",status_class="2xx"} 12',
    'ckb_http_requests_total{method="POST",route="/api/v1/workspace/:slug/chat",status_class="2xx"} 8',
    'ckb_rate_limited_total{scope="v1_unknown_key"} 5',
  ].join("\n");
  assert.equal(sumMetric(sample, "ckb_http_requests_total"), 20);
  assert.equal(sumMetric(sample, "ckb_rate_limited_total"), 5);
  assert.equal(sumMetric(sample, "nonexistent_metric"), 0);
});
