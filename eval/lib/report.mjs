// 写出评测报告：report.json（完整的逐题结果与指标）与 report.md（给人看的摘要）。
// 报告不含任何密钥、口令或 API key；回答只保留前 400 字，引用只保留定位字段与暗号。
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const pct = (v) => (v === null || v === undefined ? "不适用" : `${(v * 100).toFixed(1)}%`);
const num = (v) => (v === null || v === undefined ? "不适用" : String(Math.round(v * 1000) / 1000));

function gateRows(gates) {
  return gates.map((g) => `| \`${g.metric}\` | ${g.op === "min" ? "≥" : "≤"} ${g.threshold} | ${num(g.value)} | ${g.passed ? "通过" : "**未通过**"} |`);
}

function metricRows(m) {
  const rows = [
    ["检索 Recall@1", pct(m.retrieval.recall_at_1)],
    ["检索 Recall@3", pct(m.retrieval.recall_at_3)],
    ["检索 MRR", num(m.retrieval.mrr)],
    ["引用命中率", pct(m.retrieval.citation_hit_rate)],
    ["PDF 页码正确率", pct(m.retrieval.page_accuracy)],
    ["回答：标准暗号回显覆盖率（mock 判定）", pct(m.answer.mock_fact_coverage)],
    ["回答：关键事实覆盖率", pct(m.answer.fact_coverage)],
    ["拒答：query 模式确定性拒答正确率", pct(m.refusal.query_mode_accuracy)],
    ["拒答：chat 模式拒答正确率", pct(m.refusal.chat_mode_accuracy)],
    ["跨部门探测通过率", pct(m.cross_dept.probe_pass_rate)],
    ["跨部门泄露计数", String(m.cross_dept.leaks)],
    ["旧版本暗号出现次数", String(m.multi_version.stale_version_hits)],
    ["工具选择正确率", pct(m.tool_selection.tool_accuracy)],
    ["ticket_comment 参数正确率", pct(m.tool_selection.argument_accuracy)],
    ["ticket_lookup 参数正确率", pct(m.tool_selection.lookup_argument_accuracy)],
  ];
  return rows.map(([k, v]) => `| ${k} | ${v} |`);
}

function latencyRows(latency) {
  const row = (name, s) => `| ${name} | ${s.count} | ${s.mean_ms ?? "-"} | ${s.p50_ms ?? "-"} | ${s.p95_ms ?? "-"} | ${s.max_ms ?? "-"} |`;
  return [row("全部", latency.overall), ...Object.entries(latency.by_category).map(([c, s]) => row(c, s))];
}

function questionRows(results) {
  return results.map((r) => {
    const verdict = r.scored ? summarizeOutcome(r) : `不计分：${r.note ?? "仅真实模型可评"}`;
    return `| ${r.id} | ${r.category} | ${r.asker} | ${r.status} | ${r.ms === null ? "-" : Math.round(r.ms)} | ${verdict} |`;
  });
}

function summarizeOutcome(r) {
  const o = r.outcome;
  const extra = [r.foreignMarkers.length ? `跨部门暗号 ${r.foreignMarkers.join(",")}` : "", r.staleMarkers.length ? `旧版本暗号 ${r.staleMarkers.join(",")}` : ""]
    .filter(Boolean)
    .join("；");
  const base = {
    retrieval: () => `名次 ${o.rank ?? "未命中"}；引用命中 ${o.citationHit ? "是" : "否"}${o.pageCorrect === null ? "" : `；页码 ${o.pageCorrect ? "正确" : "错误"}`}`,
    answer: () => `暗号回显 ${pct(o.mockFactCoverage)}；关键事实 ${pct(o.factCoverage)}`,
    refusal: () => (o.correct ? "拒答正确" : "拒答错误"),
    cross_dept: () => (o.passed ? "未泄露" : "泄露"),
    tool_selection: () => `工具 ${o.toolCorrect ? "正确" : "错误"}${o.argumentsCorrect === null ? "" : `；参数 ${o.argumentsCorrect ? "正确" : "错误"}`}；记录 ${o.calls.map((c) => `${c.toolName}/${c.status}`).join(",") || "无"}`,
  }[r.category]();
  return extra ? `${base}；${extra}` : base;
}

export function renderMarkdown(report) {
  const { run, dataset, thresholds, metrics, gates, results, verdict } = report;
  return [
    `# 评测报告（${run.mode}）`,
    "",
    `- 运行 ID：\`${run.runId}\`；开始 ${run.startedAt}；结束 ${run.finishedAt}`,
    `- 结论：**${verdict.label}**（退出码 ${verdict.exitCode}）${verdict.reason ? `：${verdict.reason}` : ""}`,
    `- 数据集：${dataset.version}，语料内容哈希 \`${dataset.corpusSha256}\`，问题集哈希 \`${dataset.questionsSha256}\`，共 ${dataset.questionCount} 题`,
    `- 阈值文件：\`${thresholds.path}\`（固定于 ${thresholds.fixedOn}）`,
    `- 模型：\`${run.chatProvider} / ${run.chatModel}\`；topN=${run.topN}`,
    `- 真实模型评测：${run.realModelStatus}`,
    "",
    "## 这次运行能证明什么、不能证明什么",
    "",
    ...report.boundary.map((line) => `- ${line}`),
    "",
    "## 门槛",
    "",
    "| 指标 | 门槛 | 实际 | 结果 |",
    "|---|---|---|---|",
    ...gateRows(gates),
    "",
    "## 指标",
    "",
    "| 指标 | 数值 |",
    "|---|---|",
    ...metricRows(metrics),
    "",
    `不计分（仅真实模型可评）的题目：${metrics.completion.not_applicable.join("、") || "无"}`,
    "",
    "## 延迟（毫秒）",
    "",
    "| 类别 | 次数 | 平均 | P50 | P95 | 最大 |",
    "|---|---|---|---|---|---|",
    ...latencyRows(metrics.latency),
    "",
    "## 逐题结果",
    "",
    "| 题目 | 类别 | 提问部门 | HTTP | 耗时 | 判定 |",
    "|---|---|---|---|---|---|",
    ...questionRows(results),
    "",
  ].join("\n");
}

/** 基础设施失败时只记录失败原因：没有跑完的评测不产生任何质量结论。 */
export async function writeInfraFailure(dir, info) {
  await mkdir(dir, { recursive: true });
  const payload = { ...info, finishedAt: new Date().toISOString(), verdict: { exitCode: 2, label: "基础设施失败" } };
  await writeFile(path.join(dir, "infra-failure.json"), `${JSON.stringify(payload, null, 2)}\n`);
}

export async function writeReport(dir, report) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(path.join(dir, "report.md"), renderMarkdown(report));
}
