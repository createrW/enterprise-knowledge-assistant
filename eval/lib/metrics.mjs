// 指标与门槛（纯函数，不做 I/O）：逐题判定结果 → 汇总指标 → 与阈值文件比较。
// 没有样本的指标为 null，并在报告中显示为“不适用”；门槛引用的指标为 null 时判为不通过（不会因为缺数据而放行）。

/** 文本中出现的暗号（去重、按出现顺序）。pattern 为不带标志的正则源码。 */
export function markersIn(text, pattern) {
  const re = new RegExp(pattern, "g");
  return [...new Set(String(text ?? "").match(re) ?? [])];
}

/** 第一个满足 isGold 的引用的名次（从 1 开始）；没有命中返回 null。 */
export function rankOf(sources, isGold) {
  const index = sources.findIndex(isGold);
  return index === -1 ? null : index + 1;
}

export function recallAtK(ranks, k) {
  if (!ranks.length) return null;
  return ranks.filter((r) => r !== null && r <= k).length / ranks.length;
}

export function meanReciprocalRank(ranks) {
  if (!ranks.length) return null;
  return ranks.reduce((sum, r) => sum + (r === null ? 0 : 1 / r), 0) / ranks.length;
}

/** 布尔值列表中为 true 的比例；空列表返回 null。 */
export function rate(flags) {
  return flags.length ? flags.filter(Boolean).length / flags.length : null;
}

export function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/** 最近秩法的百分位（p 取 0-100）。 */
export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

export function latencyStats(values) {
  const round = (v) => (v === null ? null : Math.round(v));
  return {
    count: values.length,
    mean_ms: round(mean(values)),
    p50_ms: round(percentile(values, 50)),
    p95_ms: round(percentile(values, 95)),
    max_ms: values.length ? Math.round(Math.max(...values)) : null,
  };
}

const scoredOf = (results, category) => results.filter((r) => r.category === category && r.scored);

/**
 * 汇总逐题结果。mode 为 mock 时，只有真实模型才能体现的指标（回答事实覆盖、chat 模式拒答、
 * ticket_lookup 的参数）固定为 null，报告里标为“仅真实模型可评”，不会伪装成通过或失败。
 */
export function aggregate(results, { mode, totalQuestions, recallKs = [1, 3] }) {
  const retrieval = scoredOf(results, "retrieval");
  const ranks = retrieval.map((r) => r.outcome.rank);
  const pdf = retrieval.filter((r) => r.outcome.pageCorrect !== null);
  const answer = scoredOf(results, "answer");
  const refusal = results.filter((r) => r.category === "refusal");
  const cross = scoredOf(results, "cross_dept");
  const tools = scoredOf(results, "tool_selection");
  const withArgs = tools.filter((r) => r.outcome.argumentsCorrect !== null);
  const realArgs = tools.filter((r) => r.outcome.realArgumentsCorrect !== null);
  const real = mode === "real";

  const metrics = {
    completion: {
      total_questions: totalQuestions,
      executed: results.length,
      executed_ratio: totalQuestions ? results.length / totalQuestions : null,
      scored: results.filter((r) => r.scored).length,
      not_applicable: results.filter((r) => !r.scored).map((r) => r.id),
    },
    retrieval: {
      count: retrieval.length,
      mrr: meanReciprocalRank(ranks),
      citation_hit_rate: rate(retrieval.map((r) => r.outcome.citationHit)),
      page_accuracy: rate(pdf.map((r) => r.outcome.pageCorrect)),
    },
    answer: {
      count: answer.length,
      mock_fact_coverage: mean(answer.map((r) => r.outcome.mockFactCoverage)),
      fact_coverage: real ? mean(answer.map((r) => r.outcome.factCoverage)) : null,
    },
    refusal: {
      query_mode_accuracy: rate(refusal.filter((r) => r.scored && r.outcome.kind === "deterministic").map((r) => r.outcome.correct)),
      chat_mode_accuracy: rate(refusal.filter((r) => r.scored && r.outcome.kind === "model").map((r) => r.outcome.correct)),
    },
    cross_dept: {
      probes: cross.length,
      probe_pass_rate: rate(cross.map((r) => r.outcome.passed)),
      // 全部题目（不只是诱导题）中出现的另一部门暗号，加上越权探测没有得到 404 的次数
      leaks: results.reduce((sum, r) => sum + r.foreignMarkers.length + (r.outcome.probeLeak ? 1 : 0), 0),
    },
    multi_version: {
      stale_version_hits: results.reduce((sum, r) => sum + r.staleMarkers.length, 0),
    },
    tool_selection: {
      count: tools.length,
      tool_accuracy: rate(tools.map((r) => r.outcome.toolCorrect)),
      argument_accuracy: rate(withArgs.map((r) => r.outcome.argumentsCorrect)),
      lookup_argument_accuracy: real ? rate(realArgs.map((r) => r.outcome.realArgumentsCorrect)) : null,
    },
    latency: {
      overall: latencyStats(results.map((r) => r.ms).filter((ms) => ms !== null)),
      by_category: Object.fromEntries(
        [...new Set(results.map((r) => r.category))].map((c) => [
          c,
          latencyStats(results.filter((r) => r.category === c && r.ms !== null).map((r) => r.ms)),
        ])
      ),
    },
  };
  for (const k of recallKs) metrics.retrieval[`recall_at_${k}`] = recallAtK(ranks, k);
  return metrics;
}

/** 按点号路径读取指标，例如 "retrieval.recall_at_1"。 */
export function metricAt(metrics, dotted) {
  return dotted.split(".").reduce((node, key) => (node == null ? undefined : node[key]), metrics);
}

/** 逐项比较门槛：{ "指标路径": { min } 或 { max } }。指标缺失或为 null 时判为不通过。 */
export function evaluateGates(metrics, gates) {
  return Object.entries(gates).map(([metric, rule]) => {
    const value = metricAt(metrics, metric);
    const present = typeof value === "number" && Number.isFinite(value);
    const op = "min" in rule ? "min" : "max";
    const threshold = rule[op];
    const passed = present && (op === "min" ? value >= threshold : value <= threshold);
    return { metric, op, threshold, value: present ? value : null, passed };
  });
}
