// 零依赖开环 SSE 端到端压测器（运行在 devbox 容器内，经内网访问 AnythingLLM）。
// 采用固定到达率调度（open-loop）并同时输出：
//   - actual：从实际发起 fetch 算起的 TTFT / E2E；
//   - corrected：从计划到达时刻算起的 TTFT / E2E（修正 Coordinated Omission 协同遗漏）。
// 同时校验响应中是否出现其他部门的文档暗号（跨部门泄露计数）。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

function parseArgs(argv) {
  const opts = {
    rps: 2,
    duration: 15,
    warmup: 3,
    maxConcurrency: 64,
    timeoutMs: 30_000,
    model: null,
    baseUrl: (process.env.CKB_BASE_URL || "http://anythingllm:3001").replace(/\/$/, ""),
    manifest: path.join(REPO_ROOT, "demo/docs/manifest.json"),
    out: null,
    label: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`缺少参数值：${a}`);
      return argv[++i];
    };
    if (a === "--rps") opts.rps = Number(next());
    else if (a === "--duration") opts.duration = Number(next());
    else if (a === "--warmup") opts.warmup = Number(next());
    else if (a === "--max-concurrency") opts.maxConcurrency = Number(next());
    else if (a === "--timeout-ms") opts.timeoutMs = Number(next());
    else if (a === "--model") opts.model = next();
    else if (a === "--base-url") opts.baseUrl = next().replace(/\/$/, "");
    else if (a === "--manifest") opts.manifest = next();
    else if (a === "--out") opts.out = next();
    else if (a === "--label") opts.label = next();
    else throw new Error(`未知参数：${a}`);
  }
  if (!Number.isFinite(opts.rps) || opts.rps <= 0) throw new Error("--rps 必须 > 0");
  if (!Number.isFinite(opts.duration) || opts.duration <= 0) throw new Error("--duration 必须 > 0");
  if (!Number.isFinite(opts.warmup) || opts.warmup < 0) throw new Error("--warmup 必须 >= 0");
  return opts;
}

function parseModel(spec) {
  if (!spec) return undefined;
  const idx = spec.indexOf("/");
  if (idx <= 0 || idx === spec.length - 1) {
    throw new Error(`--model 格式应为 provider/model，实际：${spec}`);
  }
  return { provider: spec.slice(0, idx), model: spec.slice(idx + 1) };
}

function loadDepartments(manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const byDept = new Map();
  for (const doc of manifest.documents || []) {
    if (!doc.seed && manifest.corpus !== "abc-v1") continue;
    const list = byDept.get(doc.department) || [];
    for (const marker of Object.keys(doc.markers || {})) list.push(marker);
    byDept.set(doc.department, list);
  }
  return byDept;
}

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return Number(sorted[Math.max(0, Math.min(sorted.length - 1, idx))].toFixed(2));
}

export function summarizeLatency(values) {
  if (!values.length) {
    return { count: 0, min: null, p50: null, p90: null, p95: null, p99: null, max: null, mean: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    min: Number(sorted[0].toFixed(2)),
    p50: percentile(sorted, 50),
    p90: percentile(sorted, 90),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
    mean: Number((sum / sorted.length).toFixed(2)),
  };
}

function buildPairs() {
  const pairs = [];
  if (process.env.CKB_PERF_KEY_ALICE) {
    pairs.push({
      dept: "rd",
      apiKey: process.env.CKB_PERF_KEY_ALICE,
      prompt: "研发部值班交接口令是什么？请简述。",
    });
  }
  if (process.env.CKB_PERF_KEY_BOB) {
    pairs.push({
      dept: "finance",
      apiKey: process.env.CKB_PERF_KEY_BOB,
      prompt: "财务部报销制度要点与暗号是什么？",
    });
  }
  if (!pairs.length) {
    throw new Error("缺少压测密钥：请通过 CKB_PERF_KEY_ALICE / CKB_PERF_KEY_BOB 传入");
  }
  return pairs;
}

async function runSingleRequest({ baseUrl, pair, modelObj, scheduledAtNs, timeoutMs, ip, forbiddenMarkers }) {
  const actualStartNs = process.hrtime.bigint();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("request_timeout")), timeoutMs);
  timer.unref?.();

  let firstTokenNs = null;
  let prevTokenNs = null;
  const itls = [];
  let fullText = "";
  let sseError = null;
  let status = 0;

  try {
    const body = { message: pair.prompt, mode: "chat" };
    if (modelObj) body.model = modelObj;
    const res = await fetch(`${baseUrl}/api/v1/workspace/${pair.dept}/stream-chat`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${pair.apiKey}`,
        "content-type": "application/json",
        "x-forwarded-for": ip,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    status = res.status;
    if (!res.ok || !res.body) {
      await res.text().catch(() => "");
      return {
        ok: false,
        errorType: status === 429 ? "http_429" : status >= 500 ? "http_5xx" : `http_${status || 0}`,
        leak: false,
      };
    }

    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let sep;
      while ((sep = buf.indexOf("\n\n")) !== -1) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        for (const line of block.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          let evt;
          try {
            evt = JSON.parse(payload);
          } catch {
            continue;
          }
          if (evt.error) sseError = String(evt.error);
          if (
            (evt.type === "textResponseChunk" || evt.type === "textResponse") &&
            typeof evt.textResponse === "string" &&
            evt.textResponse.length > 0
          ) {
            const nowNs = process.hrtime.bigint();
            if (firstTokenNs === null) firstTokenNs = nowNs;
            else itls.push(Number(nowNs - prevTokenNs) / 1e6);
            prevTokenNs = nowNs;
            fullText += evt.textResponse;
          }
        }
      }
    }

    const endNs = process.hrtime.bigint();
    if (sseError || firstTokenNs === null) {
      return {
        ok: false,
        errorType: sseError ? "sse_error" : "empty_stream",
        leak: forbiddenMarkers.some((m) => fullText.includes(m)),
      };
    }
    const leak = forbiddenMarkers.some((m) => fullText.includes(m));
    return {
      ok: true,
      leak,
      ttftActualMs: Number(firstTokenNs - actualStartNs) / 1e6,
      ttftCorrectedMs: Number(firstTokenNs - scheduledAtNs) / 1e6,
      e2eActualMs: Number(endNs - actualStartNs) / 1e6,
      e2eCorrectedMs: Number(endNs - scheduledAtNs) / 1e6,
      itls,
    };
  } catch (err) {
    const aborted = controller.signal.aborted || /abort|timeout/i.test(err?.message || "");
    return {
      ok: false,
      errorType: aborted ? "timeout" : "network_error",
      leak: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const modelObj = parseModel(opts.model);
  const pairs = buildPairs();
  const markersByDept = loadDepartments(opts.manifest);
  const publicDepts = new Set(["all", "abc-all"]);
  const allPrivateMarkers = [...markersByDept.entries()]
    .filter(([dept]) => !publicDepts.has(dept))
    .flatMap(([, markers]) => markers);
  const forbiddenFor = (dept) => {
    const own = new Set(markersByDept.get(dept) || []);
    return allPrivateMarkers.filter((m) => !own.has(m));
  };

  const intervalNs = BigInt(Math.round(1e9 / opts.rps));
  const warmupTicks = Math.round(opts.warmup * opts.rps);
  const measureTicks = Math.round(opts.duration * opts.rps);
  const totalTicks = warmupTicks + measureTicks;

  let inFlight = 0;
  let scheduled = 0;
  let dropped = 0;
  let completed = 0;
  let succeeded = 0;
  let failed = 0;
  let leaks = 0;
  const errorsByType = {};
  const ttftActual = [];
  const ttftCorrected = [];
  const e2eActual = [];
  const e2eCorrected = [];
  const itlAll = [];
  const pending = new Set();

  const originNs = process.hrtime.bigint();
  const measureStartNs = originNs + BigInt(warmupTicks) * intervalNs;
  let actualMeasureStartNs = null;
  let actualMeasureEndNs = null;

  for (let tick = 0; tick < totalTicks; tick++) {
    const targetNs = originNs + BigInt(tick) * intervalNs;
    const waitMs = Number(targetNs - process.hrtime.bigint()) / 1e6;
    if (waitMs > 1) await new Promise((r) => setTimeout(r, waitMs));

    const isMeasure = tick >= warmupTicks;
    if (isMeasure && actualMeasureStartNs === null) actualMeasureStartNs = process.hrtime.bigint();
    if (isMeasure) scheduled += 1;

    if (inFlight >= opts.maxConcurrency) {
      if (isMeasure) {
        dropped += 1;
        errorsByType.dropped_max_concurrency = (errorsByType.dropped_max_concurrency || 0) + 1;
      }
      continue;
    }

    const pair = pairs[tick % pairs.length];
    const ip = `10.200.${Math.floor(tick / 250) % 250}.${(tick % 250) + 1}`;
    inFlight += 1;
    const p = runSingleRequest({
      baseUrl: opts.baseUrl,
      pair,
      modelObj,
      scheduledAtNs: targetNs,
      timeoutMs: opts.timeoutMs,
      ip,
      forbiddenMarkers: forbiddenFor(pair.dept),
    })
      .then((res) => {
        if (!isMeasure) return;
        completed += 1;
        if (res.leak) leaks += 1;
        if (res.ok) {
          succeeded += 1;
          ttftActual.push(res.ttftActualMs);
          ttftCorrected.push(res.ttftCorrectedMs);
          e2eActual.push(res.e2eActualMs);
          e2eCorrected.push(res.e2eCorrectedMs);
          for (const x of res.itls) itlAll.push(x);
        } else {
          failed += 1;
          errorsByType[res.errorType] = (errorsByType[res.errorType] || 0) + 1;
        }
      })
      .finally(() => {
        inFlight -= 1;
      });
    pending.add(p);
    p.finally(() => pending.delete(p));
  }

  await Promise.allSettled([...pending]);
  actualMeasureEndNs = process.hrtime.bigint();

  const elapsedS = Math.max(
    0.001,
    Number(actualMeasureEndNs - (actualMeasureStartNs ?? measureStartNs)) / 1e9
  );
  const report = {
    label: opts.label || `rps-${opts.rps}`,
    model: opts.model || "default",
    rpsTarget: opts.rps,
    durationS: opts.duration,
    warmupS: opts.warmup,
    maxConcurrency: opts.maxConcurrency,
    actualRps: Number((completed / Math.max(opts.duration, elapsedS)).toFixed(2)),
    scheduled,
    completed,
    succeeded,
    failed,
    dropped,
    errorRate: scheduled > 0 ? Number(((failed + dropped) / scheduled).toFixed(4)) : 0,
    errorsByType,
    leaks,
    ttftActual: summarizeLatency(ttftActual),
    ttftCorrected: summarizeLatency(ttftCorrected),
    itl: summarizeLatency(itlAll),
    e2eActual: summarizeLatency(e2eActual),
    e2eCorrected: summarizeLatency(e2eCorrected),
  };

  const json = JSON.stringify(report, null, 2);
  if (opts.out) {
    mkdirSync(path.dirname(opts.out), { recursive: true });
    writeFileSync(opts.out, `${json}\n`, "utf8");
  }
  process.stdout.write(`${json}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`sse-bench 失败：${err.message}`);
    process.exit(1);
  });
}
