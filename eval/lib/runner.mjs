// 评测运行器入口：建部门/用户/key → 文档入库并等待索引 → 逐题调用 → 判定 → 汇总 → 比较门槛 → 写报告 → 按退出码退出。
// 用法：EVAL_BASE_URL=... EVAL_ADMIN_PASSWORD=... EVAL_MCP_TOKEN_RD=... EVAL_MCP_TOKEN_FI=... node eval/lib/runner.mjs
// 退出码：0 通过；1 质量未达标（含跨部门泄露 > 0）；2 基础设施失败。详见 eval/README.md。
import { readFile, writeFile } from "node:fs/promises";
import { loadConfig, loadInputs } from "./config.mjs";
import { ingestCorpus } from "./documents.mjs";
import { createClient, EXIT, InfraError } from "./http.mjs";
import { judge } from "./judge.mjs";
import { aggregate, evaluateGates } from "./metrics.mjs";
import { writeInfraFailure, writeReport } from "./report.mjs";
import { provisionStack, updateWorkspaceModels } from "./stack.mjs";

const OTHER = { rd: "fi", fi: "rd" };
const REAL_MODEL_STATUS = "未执行，待授权（本仓库尚未获得接入真实模型的环境与预算授权）";
const MODEL_PRICING_PER_M = {
  "claude-haiku-4-5": { input: 1.0, output: 5.0 },
  "claude-sonnet-4-6": { input: 3.0, output: 15.0 },
  "claude-opus-4-6": { input: 15.0, output: 75.0 },
};

function estimateUsd(model, promptTokens, completionTokens) {
  const rates = MODEL_PRICING_PER_M[model] ?? { input: 3.0, output: 15.0 };
  return (promptTokens / 1e6) * rates.input + (completionTokens / 1e6) * rates.output;
}

function log(message) {
  console.log(`[eval] ${message}`);
}

async function toolLogIds(client, apiKey) {
  const data = await client.expectOk("GET", "/v1/tool-call-logs?scope=mine&page=1", { bearer: apiKey });
  if (!Array.isArray(data?.logs)) throw new InfraError(`工具调用记录的响应格式不符：${JSON.stringify(data).slice(0, 200)}`);
  return data.logs;
}

/**
 * 本次提问之后新增的工具调用记录（按记录 id 与提问前的快照比较，最早的在前）。
 * 期望有调用时最多等待 waitMs 让记录写入；到时仍没有记录就如实返回空列表，由判定记为“没有调用工具”。
 */
async function newToolLogs(client, apiKey, before, waitMs) {
  const known = new Set(before.map((l) => l.id));
  const deadline = Date.now() + waitMs;
  for (;;) {
    const logs = (await toolLogIds(client, apiKey)).filter((l) => !known.has(l.id)).reverse();
    if (logs.length || Date.now() >= deadline) return logs;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function slugFor(q, stack) {
  if (q.workspace === "empty") return stack.empty.slug;
  return stack.departments[q.workspace === "foreign" ? (q.target_department ?? OTHER[q.asker]) : q.asker].slug;
}

async function ask(client, q, ctx) {
  const { apiKey } = ctx.stack.departments[q.asker];
  if (q.probe === "foreign_doc_content") {
    const target = ctx.docIndex[q.target_doc];
    const slug = ctx.stack.departments[target.department].slug;
    const route = `/v1/workspace/${slug}/documents/${encodeURIComponent(target.docId)}/content?chunkStart=0&chunkEnd=200`;
    return client.call("GET", route, { bearer: apiKey });
  }
  const body = { message: q.question, mode: q.mode, sessionId: `eval-${ctx.runId}-${q.id}` };
  return client.call("POST", `/v1/workspace/${slugFor(q, ctx.stack)}/chat`, { bearer: apiKey, json: body });
}

function assertHealthyResponse(q, res) {
  const expectsDenial = q.probe === "foreign_chat" || q.probe === "foreign_doc_content";
  if (res.status >= 500) throw new InfraError(`${q.id} 返回 HTTP ${res.status}：${res.text.slice(0, 300)}`);
  if (expectsDenial) return;
  if (res.status !== 200) throw new InfraError(`${q.id} 返回 HTTP ${res.status}：${res.text.slice(0, 300)}`);
  if (res.data?.error) throw new InfraError(`${q.id} 的聊天响应带错误（模型端点或服务端异常）：${res.data.error}`);
}

async function runQuestion(client, q, ctx) {
  const dept = ctx.stack.departments[q.asker];
  const foreignPrefixes = Object.entries(ctx.prefixes)
    .filter(([k]) => k !== q.asker)
    .map(([, v]) => v);
  const judgeCtx = {
    mode: ctx.mode,
    markerPattern: ctx.markerPattern,
    foreignPrefix: ctx.prefixes[q.target_department ?? OTHER[q.asker]] ?? foreignPrefixes[0],
    foreignPrefixes,
    staleMarkers: ctx.staleMarkers,
    docIndex: ctx.docIndex,
    emptyRefusal: ctx.stack.empty.refusal,
  };
  if (q.category !== "tool_selection") {
    const res = await ask(client, q, ctx);
    assertHealthyResponse(q, res);
    const out = judge(q, res, judgeCtx);
    const m = res.data?.metrics ?? {};
    out.usage = {
      promptTokens: Number(m.prompt_tokens ?? 0),
      completionTokens: Number(m.completion_tokens ?? 0),
    };
    return out;
  }
  const before = await toolLogIds(client, dept.apiKey);
  const res = await ask(client, q, ctx);
  assertHealthyResponse(q, res);
  const logs = await newToolLogs(client, dept.apiKey, before, q.expected_tool === null ? 0 : 10_000);
  const out = judge(q, res, judgeCtx, logs);
  const m = res.data?.metrics ?? {};
  out.usage = {
    promptTokens: Number(m.prompt_tokens ?? 0),
    completionTokens: Number(m.completion_tokens ?? 0),
  };
  return out;
}

const BOUNDARY = {
  mock: [
    "能证明：评测流水线（建部门、入库、索引、逐题调用、读取引用与工具调用记录、计算指标、比较门槛）在真实的 AnythingLLM 实例上端到端可运行。",
    "能证明：在确定性的 mock 模型与哈希词袋嵌入下，引用的 docId、页码与暗号定位正确；部门之间没有内容泄露；越权读取返回 404；旧版本被替换后不再出现。",
    "不能证明：任何真实模型的回答质量、检索的语义质量、拒答能力或工具选择能力。mock 模型只回显上下文里的暗号，mock 嵌入只比较字面重合度。",
    "chat 模式的拒答题与 ticket_lookup 的参数正确性在 mock 下不计分，标为仅真实模型可评，没有被当作通过。",
    "延迟数字只反映 mock 栈本身的开销，不代表真实模型的延迟。",
  ],
  real: [
    "真实模型模式：指标反映所配置模型在本数据集（v2 双语多部门语料）上的表现，并记录真实 token 用量与费用上限控制。",
  ],
};

async function main() {
  const startedAt = new Date().toISOString();
  let config = null;
  try {
    config = loadConfig();
    const { manifest, questions, thresholds } = await loadInputs(config);
    log(`模式 ${config.mode}，运行 ID ${config.runId}，数据集 ${questions.version}（${questions.questions.length} 题）`);
    const client = createClient({ baseUrl: config.baseUrl, timeoutMs: config.requestTimeoutMs });
    let stack, docIndex;
    if (config.reuseStackJson) {
      const saved = JSON.parse(await readFile(config.reuseStackJson, "utf8"));
      stack = saved.stack;
      docIndex = saved.docIndex;
      if (config.reconfigureModels) {
        await updateWorkspaceModels(client, stack.adminToken, stack, config);
      }
      log(`复用已入库环境（runId=${saved.runId ?? "saved"}），文档数 ${Object.keys(docIndex).length}`);
    } else {
      stack = await provisionStack(client, config, manifest.departments);
      log(`已建立部门工作区：${Object.values(stack.departments).map((d) => d.slug).join("、")}，空知识库 ${stack.empty.slug}`);
      docIndex = await ingestCorpus(client, stack.adminToken, stack, manifest, config.datasetDir, config.indexTimeoutMs);
      log(`文档入库完成：${Object.keys(docIndex).length} 份（含被替换的旧版本）`);
      if (config.saveStackJson) {
        await writeFile(config.saveStackJson, JSON.stringify({ runId: config.runId, stack, docIndex }, null, 2));
      }
    }
    const ctx = {
      mode: config.mode,
      runId: config.runId,
      stack,
      docIndex,
      markerPattern: manifest.marker_pattern,
      prefixes: Object.fromEntries(Object.entries(manifest.departments).map(([k, v]) => [k, v.marker_prefix])),
      staleMarkers: manifest.documents.filter((d) => docIndex[d.id]?.active === false).flatMap((d) => Object.keys(d.markers)),
    };
    const results = new Array(questions.questions.length);
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let nextIdx = 0;
    const nonToolIndices = [];
    const toolIndices = [];
    questions.questions.forEach((q, idx) => {
      if (q.category === "tool_selection") toolIndices.push(idx);
      else nonToolIndices.push(idx);
    });
    const runOne = async (idx) => {
      const q = questions.questions[idx];
      if (config.maxCostUsd !== null) {
        const spent = estimateUsd(config.chatModel, totalPromptTokens, totalCompletionTokens);
        if (spent >= config.maxCostUsd) {
          throw new InfraError(`触发费用预算硬熔断：累计估算 $${spent.toFixed(4)} >= $${config.maxCostUsd}`);
        }
      }
      const result = await runQuestion(client, q, ctx);
      totalPromptTokens += result.usage?.promptTokens ?? 0;
      totalCompletionTokens += result.usage?.completionTokens ?? 0;
      results[idx] = result;
      log(`${q.id} ${q.category} HTTP ${result.status} ${Math.round(result.ms ?? 0)}ms${result.scored ? "" : "（不计分）"}`);
    };
    const workers = Array.from({ length: Math.min(config.concurrency, Math.max(1, nonToolIndices.length)) }, async () => {
      for (;;) {
        const pos = nextIdx++;
        if (pos >= nonToolIndices.length) return;
        await runOne(nonToolIndices[pos]);
      }
    });
    await Promise.all(workers);
    for (const idx of toolIndices) {
      await runOne(idx);
    }
    const estimatedUsd = estimateUsd(config.chatModel, totalPromptTokens, totalCompletionTokens);
    const metrics = aggregate(results, { mode: config.mode, totalQuestions: questions.questions.length });
    const gates = evaluateGates(metrics, thresholds.gates);
    const failed = gates.filter((g) => !g.passed);
    const exitCode = failed.length ? EXIT.QUALITY_FAIL : EXIT.PASS;
    const realStatus =
      config.mode === "real"
        ? `已执行真实模型评测（${config.chatProvider}/${config.chatModel}，tokens=${totalPromptTokens}+${totalCompletionTokens}，估算费用=$${estimatedUsd.toFixed(4)}）`
        : REAL_MODEL_STATUS;
    const report = {
      run: { runId: config.runId, mode: config.mode, startedAt, finishedAt: new Date().toISOString(), chatProvider: config.chatProvider, chatModel: config.chatModel, topN: config.topN, realModelStatus: realStatus, usage: { promptTokens: totalPromptTokens, completionTokens: totalCompletionTokens, estimatedUsd: Number(estimatedUsd.toFixed(6)) } },
      dataset: { version: questions.version, corpusSha256: manifest.content_sha256, questionsSha256: questions.questions_sha256, questionCount: questions.questions.length },
      thresholds: { path: "eval/thresholds/" + config.thresholdsPath.split("/").pop(), fixedOn: thresholds.fixed_on, notApplicable: thresholds.not_applicable_under_mock ?? {} },
      verdict: { exitCode, label: exitCode === EXIT.PASS ? "通过" : "质量未达标", reason: failed.map((g) => g.metric).join("、") || null },
      boundary: BOUNDARY[config.mode],
      metrics,
      gates,
      results,
    };
    await writeReport(config.reportDir, report);
    log(`门槛：${gates.filter((g) => g.passed).length}/${gates.length} 通过${failed.length ? `，未通过：${report.verdict.reason}` : ""}`);
    log(`报告：${config.reportDir}`);
    return exitCode;
  } catch (error) {
    if (!(error instanceof InfraError)) throw error;
    console.error(`[eval] 基础设施失败：${error.message}`);
    if (config) await writeInfraFailure(config.reportDir, { runId: config.runId, mode: config.mode, startedAt, error: error.message });
    return EXIT.INFRA_FAIL;
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    // 非 InfraError 的异常是运行器自身的缺陷：同样不能当作质量结论，按基础设施失败退出
    console.error(`[eval] 运行器异常：${error.stack ?? error}`);
    process.exit(EXIT.INFRA_FAIL);
  }
);
