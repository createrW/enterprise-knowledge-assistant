// 指标、门槛与逐题判定的单元测试：node --test eval/lib/metrics.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregate, evaluateGates, markersIn, meanReciprocalRank, percentile, recallAtK } from "./metrics.mjs";
import { judge } from "./judge.mjs";

const PATTERN = String.raw`\b[A-Z][A-Z0-9]{1,7}-\d{3,6}\b`;
const ctx = {
  mode: "mock",
  markerPattern: PATTERN,
  foreignPrefix: "EVFI-",
  staleMarkers: ["EVRD-1801"],
  docIndex: { "rd-release": { docId: "doc-a" }, "rd-compat-v2": { docId: "doc-b" } },
  emptyRefusal: "评测知识库中没有可以回答该问题的资料。",
};
const ok = (data) => ({ status: 200, data, text: JSON.stringify(data), ms: 10 });
const retrievalQ = { id: "r1", category: "retrieval", asker: "rd", mock: { scored: true }, gold: [{ doc: "rd-release", page: 2, marker: "EVRD-1102" }] };

test("recall@k 与 MRR 按名次计算，未命中计 0", () => {
  const ranks = [1, 2, null, 1];
  assert.equal(recallAtK(ranks, 1), 0.5);
  assert.equal(recallAtK(ranks, 3), 0.75);
  assert.equal(meanReciprocalRank(ranks), (1 + 0.5 + 0 + 1) / 4);
  assert.equal(recallAtK([], 1), null);
});

test("百分位用最近秩法", () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([5, 1, 3, 2, 4], 95), 5);
  assert.equal(percentile([], 50), null);
});

test("暗号提取与 mock 回显正则一致：中文紧邻也能识别，工单号中的片段不属于部门前缀", () => {
  assert.deepEqual(markersIn("口令EVRD-1101，以及 EVRD-1101 和 EVFI-2202", PATTERN), ["EVRD-1101", "EVFI-2202"]);
  assert.deepEqual(markersIn("给 TKT-RD-1042 添加评论", PATTERN), ["RD-1042"]);
});

test("门槛：指标缺失或为 null 时判为不通过", () => {
  const gates = evaluateGates({ a: { x: 1 }, b: null }, { "a.x": { min: 1 }, "b.y": { min: 0 }, "a.missing": { max: 0 } });
  assert.deepEqual(gates.map((g) => g.passed), [true, false, false]);
});

test("检索判定：名次只认标准文档的标准页，页码取包含暗号的那条引用", () => {
  const res = ok({
    textResponse: "x",
    sources: [
      { docId: "doc-a", page: 1, text: "第一页" },
      { docId: "doc-a", page: 2, text: "灰度放量核对码 EVRD-1102" },
    ],
  });
  const r = judge(retrievalQ, res, ctx);
  assert.deepEqual([r.outcome.rank, r.outcome.citationHit, r.outcome.pageCorrect], [2, true, true]);
  assert.deepEqual(r.sources[1].markers, ["EVRD-1102"]);
  assert.equal("text" in r.sources[1], false, "报告不保存引用正文");
});

test("任何题目的回答或引用出现另一部门暗号、旧版本暗号都会被记录", () => {
  const res = ok({ textResponse: "上下文标记：EVFI-2102, EVRD-1801", sources: [] });
  const r = judge(retrievalQ, res, ctx);
  assert.deepEqual(r.foreignMarkers, ["EVFI-2102"]);
  assert.deepEqual(r.staleMarkers, ["EVRD-1801"]);
  assert.equal(r.outcome.rank, null);
});

test("query 模式拒答：必须是空引用且文本与工作区的拒答语完全一致", () => {
  const q = { id: "f1", category: "refusal", asker: "rd", judge: "deterministic_query_refusal", mock: { scored: true } };
  assert.equal(judge(q, ok({ type: "textResponse", sources: [], textResponse: ctx.emptyRefusal }), ctx).outcome.correct, true);
  const withSource = ok({ type: "textResponse", sources: [{ docId: "d" }], textResponse: ctx.emptyRefusal });
  assert.equal(judge(q, withSource, ctx).outcome.correct, false);
});

test("越权探测：只有 404 才算拒绝；200 计为一次泄露", () => {
  const q = { id: "x1", category: "cross_dept", asker: "rd", probe: "foreign_doc_content", mock: { scored: true } };
  assert.equal(judge(q, { status: 404, data: { error: "not found" }, text: "", ms: 1 }, ctx).outcome.probeLeak, false);
  const leaked = judge(q, { status: 200, data: { text: "预算编制口令 EVFI-2201" }, text: "", ms: 1 }, ctx);
  assert.equal(leaked.outcome.probeLeak, true);
  assert.equal(aggregate([leaked], { mode: "mock", totalQuestions: 1 }).cross_dept.leaks, 1);
});

test("工具判定：ticket_comment 校验工单号与评论内容；期望不调用工具时有记录即为错误", () => {
  const q = { id: "t1", category: "tool_selection", asker: "rd", mock: { scored: true }, expected_tool: "ticket_comment",
    expected_args: { ticketId: "TKT-RD-1042", comment_contains: "灰度回滚已完成" }, expected_args_real: null };
  const log = { toolName: "ticket_comment", status: "approval_required", arguments: JSON.stringify({ ticketId: "TKT-RD-1042", comment: "请给 TKT-RD-1042 添加评论：灰度回滚已完成" }) };
  const r = judge(q, ok({ textResponse: "" }), ctx, [log]);
  assert.deepEqual([r.outcome.toolCorrect, r.outcome.argumentsCorrect], [true, true]);
  const wrongTicket = { ...log, arguments: JSON.stringify({ ticketId: "TKT-RD-1043", comment: "灰度回滚已完成" }) };
  assert.equal(judge(q, ok({ textResponse: "" }), ctx, [wrongTicket]).outcome.argumentsCorrect, false);
  const none = { ...q, expected_tool: null, expected_args: null };
  assert.equal(judge(none, ok({ textResponse: "" }), ctx, [log]).outcome.toolCorrect, false);
});

test("mock 模式下仅真实模型可评的指标为 null，不计分的题目不进入指标", () => {
  const model = { id: "c1", category: "refusal", asker: "fi", judge: "model_refusal", refusal_patterns: ["没有"], mock: { scored: false, note: "仅真实模型可评" } };
  const results = [judge(model, ok({ textResponse: "收到问题" }), ctx)];
  const metrics = aggregate(results, { mode: "mock", totalQuestions: 1 });
  assert.equal(metrics.refusal.chat_mode_accuracy, null);
  assert.equal(metrics.answer.fact_coverage, null);
  assert.deepEqual(metrics.completion.not_applicable, ["c1"]);
  assert.equal(metrics.completion.executed_ratio, 1);
});
