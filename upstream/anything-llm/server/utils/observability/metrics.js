/**
 * 指标（KTD6）：prom-client 注册表，由独立的内部端口（METRICS_PORT，默认 9464）提供，
 * 不向宿主机发布；设置了 METRICS_TOKEN 时要求 Bearer 令牌。
 *
 * 标签只取有限枚举值、路由模板与配置内的名称（provider、模型、MCP 服务），不出现用户标识、
 * 文档内容或密钥（计划附录 B）。所有记录函数都吞掉自身的异常：指标出错不能影响请求处理。
 */
const http = require("node:http");
const crypto = require("node:crypto");
const { monitorEventLoopDelay } = require("node:perf_hooks");
const client = require("prom-client");

const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

const LATENCY_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60,
];
const LONG_BUCKETS = [0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600];
const TTFT_BUCKETS = [
  0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 8, 13, 20,
];

/** 标签值：去掉控制字符，截断到 64 个字符；空值用 fallback。 */
function label(value, fallback = "unknown") {
  const text = String(value ?? "")
    // 标签值里不允许出现控制字符，这里就是要匹配它们
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 64);
  return text || fallback;
}

/** 执行一次记录；记录本身出错只写一条警告，不向调用方抛出。 */
function safely(record) {
  try {
    record();
  } catch (error) {
    console.warn(`[metrics] record failed: ${error?.message}`);
  }
}

const counter = (name, help, labelNames = []) =>
  new client.Counter({ name, help, labelNames, registers: [registry] });
const histogram = (name, help, labelNames, buckets) =>
  new client.Histogram({
    name,
    help,
    labelNames,
    buckets,
    registers: [registry],
  });

const httpRequests = counter(
  "ckb_http_requests_total",
  "HTTP requests by route template and status class.",
  ["method", "route", "status_class"]
);
const httpDuration = histogram(
  "ckb_http_request_duration_seconds",
  "HTTP request duration by route template.",
  ["method", "route"],
  LATENCY_BUCKETS
);
const authzDenials = counter(
  "ckb_authz_denials_total",
  "Requests refused because the caller may not access the resource.",
  ["surface", "reason"]
);
const authFailures = counter(
  "ckb_auth_failures_total",
  "Failed logins and rejected API keys.",
  ["kind", "reason"]
);
const indexAttempts = counter(
  "ckb_index_job_attempts_total",
  "Finished index job attempts by operation and outcome.",
  ["operation", "outcome"]
);
const indexDuration = histogram(
  "ckb_index_job_duration_seconds",
  "Index job attempt duration by operation.",
  ["operation"],
  LONG_BUCKETS
);
const llmRequests = counter(
  "ckb_llm_requests_total",
  "Model calls by provider, model and outcome (success, error, timeout, aborted).",
  ["provider", "model", "outcome"]
);
const llmDuration = histogram(
  "ckb_llm_request_duration_seconds",
  "Model call duration by provider and model.",
  ["provider", "model"],
  LONG_BUCKETS
);
const llmTtft = histogram(
  "ckb_llm_ttft_seconds",
  "Time to first token for streaming model calls by provider and model.",
  ["provider", "model"],
  TTFT_BUCKETS
);
const llmTokens = counter(
  "ckb_llm_tokens_total",
  "Model tokens by provider, model and direction (input, output).",
  ["provider", "model", "direction"]
);
const retrievalDuration = histogram(
  "ckb_retrieval_duration_seconds",
  "Retrieval duration by mode (vector, rerank).",
  ["mode"],
  LATENCY_BUCKETS
);
const retrievalResults = histogram(
  "ckb_retrieval_results",
  "Number of results returned per retrieval by mode.",
  ["mode"],
  [0, 1, 2, 4, 8, 16, 32, 64]
);
const toolCalls = counter(
  "ckb_tool_calls_total",
  "MCP tool calls by server and final status.",
  ["server", "status"]
);
const toolDuration = histogram(
  "ckb_tool_call_duration_seconds",
  "Duration of executed MCP tool calls by server.",
  ["server"],
  LONG_BUCKETS
);
const unhandledErrors = counter(
  "ckb_unhandled_errors_total",
  "Unhandled rejections and uncaught exceptions caught by the process guards.",
  ["kind"]
);
// 限流（U13，KTD17）：scope 为限流器名称（有限枚举），用于判断限流是否误伤
const rateLimited = counter(
  "ckb_rate_limited_total",
  "Requests answered 429 by a rate limiter, by limiter scope.",
  ["scope"]
);
// 生产模式下 TRUST_PROXY 为 0 却收到 X-Forwarded-For 时置 1：此时全部用户共用代理地址，一个来源的失败会让全员被限流
const proxyMisconfig = new client.Gauge({
  name: "ckb_proxy_misconfig",
  help: "1 when requests carry X-Forwarded-For in production while TRUST_PROXY is 0 (everyone shares the proxy address).",
  registers: [registry],
});
proxyMisconfig.set(0);

const dbBusyRetries = counter(
  "ckb_db_busy_retries_total",
  "SQLite writes retried after a lock conflict, by model and action.",
  ["model", "action"]
);

const STAGE_BUCKETS = [
  0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5,
  10, 30,
];
const chatStageDuration = histogram(
  "ckb_chat_stage_duration_seconds",
  "Per-stage duration of chat request execution in seconds.",
  ["stage"],
  STAGE_BUCKETS
);

const EVENT_LOOP_LAG_BUCKETS = [
  0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5,
];
const nodejsEventLoopLag = histogram(
  "ckb_nodejs_eventloop_lag_seconds",
  "Observed Node.js event loop delay (p99 per sampling window, perf_hooks.monitorEventLoopDelay).",
  [],
  EVENT_LOOP_LAG_BUCKETS
);

function recordChatStage(stage, durationSeconds) {
  safely(() => {
    if (Number.isFinite(durationSeconds) && durationSeconds >= 0) {
      chatStageDuration.observe({ stage: label(stage) }, durationSeconds);
    }
  });
}

async function measureChatStage(stage, fn) {
  const t0 = process.hrtime.bigint();
  try {
    return await fn();
  } finally {
    recordChatStage(stage, Number(process.hrtime.bigint() - t0) / 1e9);
  }
}

// 由抓取时回调计算的指标：数据来源在数据库或就绪探针中，值随抓取刷新。
let indexJobSource = null;
new client.Gauge({
  name: "ckb_index_jobs",
  help: "Index jobs by status.",
  labelNames: ["status"],
  registers: [registry],
  async collect() {
    if (!indexJobSource) return;
    this.reset();
    const { byStatus } = await indexJobSource();
    for (const [status, count] of Object.entries(byStatus))
      this.set({ status: label(status) }, count);
  },
});
new client.Gauge({
  name: "ckb_index_job_oldest_queued_seconds",
  help: "Age of the oldest queued index job (0 when the queue is empty).",
  registers: [registry],
  async collect() {
    if (!indexJobSource) return;
    const { oldestQueuedAt } = await indexJobSource();
    this.set(
      oldestQueuedAt
        ? Math.max(0, (Date.now() - oldestQueuedAt.getTime()) / 1000)
        : 0
    );
  },
});

let readinessSource = null;
new client.Gauge({
  name: "ckb_ready",
  help: "1 when every readiness probe passes, otherwise 0.",
  registers: [registry],
  async collect() {
    if (!readinessSource) return;
    const { ready } = await readinessSource();
    this.set(ready ? 1 : 0);
  },
});

/** 注入索引任务统计的来源（避免本模块在加载时依赖数据库模型）。 */
function setIndexJobSource(fn) {
  indexJobSource = fn;
}

/** 注入就绪检查的来源（readiness.js 在加载时注册）。 */
function setReadinessSource(fn) {
  readinessSource = fn;
}

function statusClass(status) {
  const code = Number(status);
  return Number.isInteger(code) && code >= 100 && code < 600
    ? `${Math.floor(code / 100)}xx`
    : "unknown";
}

function recordHttpRequest({ method, route, status, durationSeconds }) {
  safely(() => {
    const labels = { method: label(method), route: label(route, "unmatched") };
    httpRequests.inc({ ...labels, status_class: statusClass(status) });
    if (Number.isFinite(durationSeconds))
      httpDuration.observe(labels, durationSeconds);
  });
}

function recordAuthzDenial(surface, reason) {
  safely(() =>
    authzDenials.inc({ surface: label(surface), reason: label(reason) })
  );
}

function recordAuthFailure(kind, reason) {
  safely(() => authFailures.inc({ kind: label(kind), reason: label(reason) }));
}

function recordIndexAttempt({ operation, outcome, durationSeconds }) {
  safely(() => {
    indexAttempts.inc({ operation: label(operation), outcome: label(outcome) });
    if (Number.isFinite(durationSeconds))
      indexDuration.observe({ operation: label(operation) }, durationSeconds);
  });
}

function recordLlmTokens({ provider, model, promptTokens, completionTokens }) {
  safely(() => {
    const labels = { provider: label(provider), model: label(model) };
    if (Number(promptTokens) > 0)
      llmTokens.inc({ ...labels, direction: "input" }, Number(promptTokens));
    if (Number(completionTokens) > 0)
      llmTokens.inc(
        { ...labels, direction: "output" },
        Number(completionTokens)
      );
  });
}

function recordLlmCall({
  provider,
  model,
  outcome,
  durationSeconds,
  promptTokens,
  completionTokens,
}) {
  safely(() => {
    const labels = { provider: label(provider), model: label(model) };
    llmRequests.inc({ ...labels, outcome: label(outcome) });
    if (Number.isFinite(durationSeconds))
      llmDuration.observe(labels, durationSeconds);
  });
  recordLlmTokens({ provider, model, promptTokens, completionTokens });
}

function recordLlmTtft({ provider, model, ttftSeconds }) {
  safely(() => {
    if (!Number.isFinite(ttftSeconds) || ttftSeconds < 0) return;
    llmTtft.observe(
      { provider: label(provider), model: label(model) },
      ttftSeconds
    );
  });
}

function recordRetrieval({ mode, durationSeconds, results }) {
  safely(() => {
    const labels = { mode: label(mode) };
    if (Number.isFinite(durationSeconds))
      retrievalDuration.observe(labels, durationSeconds);
    if (Number.isFinite(results)) retrievalResults.observe(labels, results);
  });
}

function recordToolCall({ server, status, durationSeconds }) {
  safely(() => {
    toolCalls.inc({ server: label(server), status: label(status) });
    if (Number.isFinite(durationSeconds))
      toolDuration.observe({ server: label(server) }, durationSeconds);
  });
}

function recordUnhandledError(kind) {
  safely(() => unhandledErrors.inc({ kind: label(kind) }));
}

function recordRateLimited(scope) {
  safely(() => rateLimited.inc({ scope: label(scope) }));
}

function setProxyMisconfig(value) {
  safely(() => proxyMisconfig.set(value ? 1 : 0));
}

function recordDbBusyRetry({ model, action }) {
  safely(() =>
    dbBusyRetries.inc({ model: label(model), action: label(action) })
  );
}

/** 以固定时间比较 Bearer 令牌（长度不同直接判否）。 */
function bearerMatches(header, token) {
  const match = /^Bearer\s+(.+)$/i.exec(String(header || ""));
  if (!match) return false;
  const presented = Buffer.from(match[1].trim());
  const expected = Buffer.from(String(token));
  return (
    presented.length === expected.length &&
    crypto.timingSafeEqual(presented, expected)
  );
}

/** 处理一次指标抓取请求：只有 GET /metrics；配置了令牌时校验 Bearer。 */
async function handleMetricsRequest(request, response, { token = null } = {}) {
  const path = String(request.url || "").split("?")[0];
  if (request.method !== "GET" || path !== "/metrics") {
    response.writeHead(404).end();
    return;
  }
  if (token && !bearerMatches(request.headers.authorization, token)) {
    response.writeHead(401, { "WWW-Authenticate": "Bearer" }).end();
    return;
  }
  try {
    const body = await registry.metrics();
    response.writeHead(200, { "Content-Type": registry.contentType }).end(body);
  } catch (error) {
    console.error(`[metrics] scrape failed: ${error?.message}`);
    response.writeHead(500).end();
  }
}

/**
 * 在内部端口上启动指标服务。METRICS_PORT=off 时不启动；端口被占用等错误只记日志，
 * 不影响应用本身。服务不阻止进程退出。
 * @returns {http.Server|null}
 */
function startMetricsServer({
  port = process.env.METRICS_PORT ?? "9464",
  token = process.env.METRICS_TOKEN || null,
  host = "0.0.0.0",
} = {}) {
  if (String(port).toLowerCase() === "off") return null;
  const server = http.createServer((request, response) => {
    handleMetricsRequest(request, response, { token });
  });
  server.on("error", (error) =>
    console.error(`[metrics] server error: ${error.message}`)
  );
  server.listen(Number(port), host, () =>
    console.log(
      `[metrics] serving /metrics on internal port ${server.address().port}${token ? " (Bearer token required)" : ""}`
    )
  );
  server.unref();

  try {
    const elMonitor = monitorEventLoopDelay({ resolution: 20 });
    elMonitor.enable();
    const lagTimer = setInterval(() => {
      const p99Sec = Number(elMonitor.percentile(99)) / 1e9;
      elMonitor.reset();
      safely(() => {
        if (Number.isFinite(p99Sec) && p99Sec >= 0) {
          nodejsEventLoopLag.observe(p99Sec);
        }
      });
    }, 1000);
    lagTimer.unref?.();
    server.once("close", () => {
      clearInterval(lagTimer);
      elMonitor.disable();
    });
  } catch {}

  return server;
}

module.exports = {
  registry,
  label,
  statusClass,
  bearerMatches,
  handleMetricsRequest,
  startMetricsServer,
  setIndexJobSource,
  setReadinessSource,
  recordHttpRequest,
  recordAuthzDenial,
  recordAuthFailure,
  recordIndexAttempt,
  recordLlmCall,
  recordLlmTtft,
  recordLlmTokens,
  recordRetrieval,
  recordToolCall,
  recordUnhandledError,
  recordDbBusyRetry,
  recordChatStage,
  measureChatStage,
  recordRateLimited,
  setProxyMisconfig,
};
