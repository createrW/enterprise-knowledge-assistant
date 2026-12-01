/**
 * 模型可观测性统计：从 Prometheus 指标注册表按 (provider, model) 聚合自进程启动以来的请求量、
 * 错误率、端到端延迟/TTFT 分位数与 Token 消耗。
 */
const { providerLabel } = require("../helpers/modelSelection");

const OUTCOMES = ["success", "error", "timeout", "aborted"];

/**
 * 按 Prometheus histogram_quantile 规则计算直方图分位数（线性插值）。
 * @param {Array<{le: number|string, count: number}>} buckets 累计桶
 * @param {number} q 分位点（0~1）
 * @returns {number|null} 原始单位分位值（通常为秒），无数据时返回 null
 */
function histogramQuantile(buckets, q) {
  if (!Array.isArray(buckets) || buckets.length === 0) return null;
  if (!Number.isFinite(q) || q < 0 || q > 1) return null;

  let infCount = null;
  const finite = [];
  for (const item of buckets) {
    if (!item) continue;
    const count = Number(item.count);
    if (!Number.isFinite(count) || count < 0) continue;
    if (item.le === "+Inf" || item.le === "Inf" || item.le === Infinity) {
      infCount = Math.max(infCount ?? 0, count);
      continue;
    }
    const le = Number(item.le);
    if (!Number.isFinite(le)) continue;
    finite.push({ le, count });
  }

  finite.sort((a, b) => a.le - b.le);
  if (finite.length === 0) return null;

  const total = infCount ?? finite[finite.length - 1].count;
  if (!(total > 0)) return null;

  const rank = q * total;
  if (rank <= 0) return finite[0].count > 0 ? 0 : finite[0].le;

  for (let i = 0; i < finite.length; i++) {
    const bucket = finite[i];
    if (bucket.count < rank) continue;
    const prevBound = i === 0 ? 0 : finite[i - 1].le;
    const prevCount = i === 0 ? 0 : finite[i - 1].count;
    if (bucket.count === prevCount) return prevBound;
    const fraction = (rank - prevCount) / (bucket.count - prevCount);
    return prevBound + (bucket.le - prevBound) * fraction;
  }

  // 目标落入 +Inf 桶时按 Prometheus 约定返回最大有限上界
  return finite[finite.length - 1].le;
}

const toMs = (seconds) =>
  seconds === null || !Number.isFinite(seconds)
    ? null
    : Number((seconds * 1000).toFixed(1));

function ensureEntry(map, provider, model, env) {
  const key = `${provider}\0${model}`;
  let entry = map.get(key);
  if (!entry) {
    entry = {
      provider,
      label: providerLabel(provider, env),
      model,
      requests: { success: 0, error: 0, timeout: 0, aborted: 0, total: 0 },
      durationBuckets: [],
      durationCount: 0,
      ttftBuckets: [],
      ttftCount: 0,
      tokens: { input: 0, output: 0 },
    };
    map.set(key, entry);
  }
  return entry;
}

async function readValues(registry, name) {
  const metric = registry?.getSingleMetric?.(name);
  if (!metric) return [];
  const data = await metric.get();
  return Array.isArray(data?.values) ? data.values : [];
}

function summarizeHistogram(buckets, count) {
  if (!(count > 0)) return { p50: null, p95: null, p99: null, count: 0 };
  return {
    p50: toMs(histogramQuantile(buckets, 0.5)),
    p95: toMs(histogramQuantile(buckets, 0.95)),
    p99: toMs(histogramQuantile(buckets, 0.99)),
    count,
  };
}

/**
 * 汇总各模型的请求、错误率、延迟、TTFT 与 Token 消耗。
 * @param {import("prom-client").Registry} registry
 * @param {Record<string, string|undefined>} [env]
 */
async function collectModelStats(registry, env = process.env) {
  const map = new Map();

  for (const item of await readValues(registry, "ckb_llm_requests_total")) {
    const provider = item.labels?.provider || "unknown";
    const model = item.labels?.model || "unknown";
    const outcome = item.labels?.outcome;
    const value = Number(item.value) || 0;
    const entry = ensureEntry(map, provider, model, env);
    if (OUTCOMES.includes(outcome)) entry.requests[outcome] += value;
    entry.requests.total += value;
  }

  for (const item of await readValues(registry, "ckb_llm_tokens_total")) {
    const provider = item.labels?.provider || "unknown";
    const model = item.labels?.model || "unknown";
    const dir = item.labels?.direction;
    const value = Number(item.value) || 0;
    const entry = ensureEntry(map, provider, model, env);
    if (dir === "input" || dir === "output") entry.tokens[dir] += value;
  }

  for (const item of await readValues(
    registry,
    "ckb_llm_request_duration_seconds"
  )) {
    const provider = item.labels?.provider || "unknown";
    const model = item.labels?.model || "unknown";
    const entry = ensureEntry(map, provider, model, env);
    if (item.metricName === "ckb_llm_request_duration_seconds_bucket") {
      entry.durationBuckets.push({
        le: item.labels?.le,
        count: Number(item.value) || 0,
      });
    } else if (item.metricName === "ckb_llm_request_duration_seconds_count") {
      entry.durationCount = Number(item.value) || 0;
    }
  }

  for (const item of await readValues(registry, "ckb_llm_ttft_seconds")) {
    const provider = item.labels?.provider || "unknown";
    const model = item.labels?.model || "unknown";
    const entry = ensureEntry(map, provider, model, env);
    if (item.metricName === "ckb_llm_ttft_seconds_bucket") {
      entry.ttftBuckets.push({
        le: item.labels?.le,
        count: Number(item.value) || 0,
      });
    } else if (item.metricName === "ckb_llm_ttft_seconds_count") {
      entry.ttftCount = Number(item.value) || 0;
    }
  }

  const models = Array.from(map.values())
    .map((entry) => {
      const failed =
        entry.requests.error + entry.requests.timeout + entry.requests.aborted;
      const total = entry.requests.total;
      return {
        provider: entry.provider,
        label: entry.label,
        model: entry.model,
        requests: entry.requests,
        errorRate: total > 0 ? Number((failed / total).toFixed(4)) : 0,
        latencyMs: summarizeHistogram(
          entry.durationBuckets,
          entry.durationCount
        ),
        ttftMs: summarizeHistogram(entry.ttftBuckets, entry.ttftCount),
        tokens: entry.tokens,
      };
    })
    .sort(
      (a, b) =>
        b.requests.total - a.requests.total ||
        a.provider.localeCompare(b.provider) ||
        a.model.localeCompare(b.model)
    );

  return {
    generatedAt: new Date().toISOString(),
    since: "process_start",
    models,
  };
}

module.exports = {
  histogramQuantile,
  collectModelStats,
};
