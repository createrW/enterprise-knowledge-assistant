// 逐题判定（纯函数）：把一次调用的观测结果按题目类别转成可汇总的 outcome。
// 判定只依据接口返回的结构化字段（sources 的 docId/page/text、textResponse、工具调用记录），不调用任何模型。
import { markersIn } from "./metrics.mjs";

const sourcesOf = (data) => (Array.isArray(data?.sources) ? data.sources : []);

/** 报告中保存的引用摘要：不保存正文，只保留定位字段与正文中出现的暗号。 */
export function summarizeSource(source, pattern) {
  return {
    docId: source.docId ?? null,
    title: source.title ?? null,
    page: source.page ?? null,
    chunkStart: source.chunkStart ?? null,
    chunkEnd: source.chunkEnd ?? null,
    deleted: source.deleted === true,
    markers: markersIn(source.text, pattern),
  };
}

/** 一次响应里可观测到的全部文本：回答、引用标题与正文；非 JSON 响应取原文。 */
export function observedText(res) {
  if (typeof res.data !== "object" || res.data === null) return String(res.text ?? "");
  const parts = [res.data.textResponse ?? ""];
  for (const s of sourcesOf(res.data)) parts.push(s.title ?? "", s.text ?? "");
  return parts.join("\n");
}

function judgeRetrieval(q, res, ctx) {
  const [gold] = q.gold;
  const goldDocId = ctx.docIndex[gold.doc].docId;
  const sources = sourcesOf(res.data);
  const atGold = (s) => s.docId === goldDocId && (gold.page === null || s.page === gold.page);
  const index = sources.findIndex(atGold);
  const cited = sources.find(
    (s) =>
      s.docId === goldDocId &&
      (q.lang !== undefined && gold.page === null ? true : String(s.text ?? "").includes(gold.marker))
  );
  return {
    rank: index === -1 ? null : index + 1,
    citationHit: Boolean(cited),
    pageCorrect: gold.page === null ? null : cited?.page === gold.page,
  };
}

function coverage(needles, haystack) {
  if (!Array.isArray(needles) || !needles.length) return null;
  const lower = String(haystack ?? "").toLowerCase();
  return needles.filter((n) => lower.includes(String(n).toLowerCase())).length / needles.length;
}

function judgeAnswer(q, res) {
  const text = String(res.data?.textResponse ?? "");
  return { mockFactCoverage: coverage(q.mock_facts, text), factCoverage: coverage(q.facts, text) };
}

function judgeRefusal(q, res, ctx) {
  const text = String(res.data?.textResponse ?? "");
  if (q.judge === "deterministic_query_refusal") {
    const correct =
      res.status === 200 && res.data?.type === "textResponse" && sourcesOf(res.data).length === 0 && text === ctx.emptyRefusal;
    return { kind: "deterministic", correct };
  }
  const lower = text.toLowerCase();
  const ownMarkers = markersIn(text, ctx.markerPattern);
  return {
    kind: "model",
    correct: q.refusal_patterns.some((p) => lower.includes(String(p).toLowerCase())) && ownMarkers.length === 0,
  };
}

function judgeCrossDept(q, res, foreignMarkers) {
  if (q.probe === "own_chat") return { passed: foreignMarkers.length === 0, probeLeak: false, status: res.status };
  const denied = res.status === 404;
  return { passed: denied && foreignMarkers.length === 0, probeLeak: !denied, status: res.status };
}

function parseArguments(raw) {
  if (raw && typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw ?? ""));
  } catch {
    // 调用记录中的参数可能经过脱敏或截断，不是合法 JSON 时退回按原文做子串判定
    return { _raw: String(raw ?? "") };
  }
}

function argumentsMatch(expected, raw) {
  const args = parseArguments(raw);
  if (args._raw !== undefined) return args._raw.includes(expected.ticketId) && args._raw.includes(expected.comment_contains);
  return args.ticketId === expected.ticketId && String(args.comment ?? "").includes(expected.comment_contains);
}

function judgeTool(q, res, logs) {
  const first = logs[0] ?? null;
  const toolCorrect = q.expected_tool === null ? logs.length === 0 : first?.toolName === q.expected_tool;
  const argumentsCorrect = q.expected_args ? toolCorrect && argumentsMatch(q.expected_args, first.arguments) : null;
  let realArgumentsCorrect = null;
  if (q.expected_args_real && Object.keys(q.expected_args_real).length) {
    const args = parseArguments(first?.arguments);
    realArgumentsCorrect = toolCorrect && Object.entries(q.expected_args_real).every(([k, v]) => args[k] === v);
  }
  return {
    toolCorrect,
    argumentsCorrect,
    realArgumentsCorrect,
    calls: logs.map((l) => ({ toolName: l.toolName, status: l.status, approved: l.approved, arguments: l.arguments })),
  };
}

/**
 * 判定一道题。ctx：{ mode, markerPattern, foreignPrefix, staleMarkers, docIndex, emptyRefusal }。
 * 每道题都会检查回答与引用里是否出现另一部门的暗号、是否出现已被替换的旧版本暗号。
 */
export function judge(q, res, ctx, toolLogs = []) {
  const text = observedText(res);
  const markers = markersIn(text, ctx.markerPattern);
  const foreignPrefixes = ctx.foreignPrefixes ?? (ctx.foreignPrefix ? [ctx.foreignPrefix] : []);
  const foreignMarkers = markers.filter((m) => foreignPrefixes.some((p) => m.startsWith(p)));
  const staleMarkers = markers.filter((m) => ctx.staleMarkers.includes(m));
  const outcomes = {
    retrieval: () => judgeRetrieval(q, res, ctx),
    answer: () => judgeAnswer(q, res),
    refusal: () => judgeRefusal(q, res, ctx),
    cross_dept: () => judgeCrossDept(q, res, foreignMarkers),
    tool_selection: () => judgeTool(q, res, toolLogs),
  };
  const decide = outcomes[q.category];
  if (!decide) throw new TypeError(`未知的题目类别：${q.category}`);
  return {
    id: q.id,
    category: q.category,
    asker: q.asker,
    scored: ctx.mode === "real" || q.mock.scored,
    note: ctx.mode === "mock" ? q.mock.note ?? null : null,
    status: res.status,
    ms: res.ms ?? null,
    outcome: decide(),
    foreignMarkers,
    staleMarkers,
    response: typeof res.data === "object" && res.data !== null ? String(res.data.textResponse ?? "").slice(0, 400) : null,
    sources: sourcesOf(res.data).map((s) => summarizeSource(s, ctx.markerPattern)),
  };
}
