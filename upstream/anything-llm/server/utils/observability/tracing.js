/**
 * 追踪（KTD7）：OpenTelemetry JS 2.x，精确锁定版本。只有设置了
 * OTEL_EXPORTER_OTLP_ENDPOINT（或 OTEL_EXPORTER_OTLP_TRACES_ENDPOINT）才初始化 SDK，
 * 否则所有调用都走 API 的空实现，没有额外开销。
 *
 * 只做手工埋点：HTTP 请求根 span、检索、模型调用、工具调用、索引任务；不做自动插桩，
 * 避免对 express、prisma、openai 的加载顺序产生约束。接受入站的 W3C traceparent。
 * 停止时冲刷（注册为快速停止钩子；完整的优雅停止链路在 U11）。
 */
const api = require("@opentelemetry/api");

const TRACER_NAME = "ckb-anythingllm";
/** @type {import("@opentelemetry/sdk-trace-node").NodeTracerProvider|null} */
let provider = null;

function tracer() {
  return api.trace.getTracer(TRACER_NAME);
}

/** @returns {boolean} SDK 是否已初始化（未初始化时 span 都是空实现） */
function isTracingEnabled() {
  return provider !== null;
}

/**
 * 按环境变量初始化 SDK。未设置导出端点时什么也不做，返回 null。
 * 测试可以传入 spanProcessors（例如内存导出器），代替 OTLP 导出。
 */
function initTracing({ env = process.env, spanProcessors = null } = {}) {
  if (provider) return provider;
  const endpoint =
    env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint && !spanProcessors) return null;

  const { NodeTracerProvider } = require("@opentelemetry/sdk-trace-node");
  const { BatchSpanProcessor } = require("@opentelemetry/sdk-trace-base");
  const { resourceFromAttributes } = require("@opentelemetry/resources");
  const { ATTR_SERVICE_NAME } = require("@opentelemetry/semantic-conventions");
  let processors = spanProcessors;
  if (!processors) {
    const {
      OTLPTraceExporter,
    } = require("@opentelemetry/exporter-trace-otlp-http");
    processors = [new BatchSpanProcessor(new OTLPTraceExporter())];
  }
  provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME || "anythingllm",
    }),
    spanProcessors: processors,
  });
  // 注册全局 tracer、基于 AsyncLocalStorage 的上下文管理器与 W3C traceparent 传播器
  provider.register();
  console.log(
    `[tracing] OpenTelemetry tracing enabled (${endpoint || "custom span processors"})`
  );
  return provider;
}

/** 冲刷并关闭 SDK；未初始化时什么也不做。 */
async function shutdownTracing() {
  if (!provider) return;
  const current = provider;
  provider = null;
  try {
    await current.shutdown();
  } catch (error) {
    console.error(`[tracing] shutdown failed: ${error?.message}`);
  }
}

/**
 * 为一个 HTTP 请求开始根 span：入站 traceparent 合法时沿用其追踪 ID 作为父级。
 * 未启用追踪时返回 null。
 * @returns {{span: import("@opentelemetry/api").Span, context: import("@opentelemetry/api").Context}|null}
 */
function startHttpSpan(request) {
  if (!provider) return null;
  const parent = api.propagation.extract(
    api.ROOT_CONTEXT,
    request.headers || {}
  );
  const span = tracer().startSpan(
    `HTTP ${request.method}`,
    {
      kind: api.SpanKind.SERVER,
      attributes: { "http.request.method": request.method },
    },
    parent
  );
  return {
    span,
    method: request.method,
    context: api.trace.setSpan(parent, span),
  };
}

/** 结束 HTTP 根 span，补上路由模板与状态码；5xx 记为错误。 */
function endHttpSpan(
  handle,
  { route = null, status = 0, aborted = false } = {}
) {
  if (!handle) return;
  try {
    const { span, method } = handle;
    if (route) {
      span.setAttribute("http.route", route);
      span.updateName(`HTTP ${method} ${route}`);
    }
    span.setAttribute("http.response.status_code", status);
    if (aborted) span.setAttribute("ckb.client_aborted", true);
    if (status >= 500) span.setStatus({ code: api.SpanStatusCode.ERROR });
    span.end();
  } catch {
    // 追踪出错不影响请求
  }
}

/** 在请求根 span 的上下文中执行 fn（未启用追踪时直接执行）。 */
function withHttpSpanContext(handle, fn) {
  if (!handle) return fn();
  return api.context.with(handle.context, fn);
}

/**
 * 开始一个子 span（父级是当前活动的 span），由调用方在合适的时候结束。
 * 用于跨越多个调用的阶段，例如流式模型调用从发起到读完。未启用追踪时返回 null。
 */
function startSpan(name, attributes = {}) {
  if (!provider) return null;
  return tracer().startSpan(name, { attributes });
}

/** 结束 startSpan 返回的 span；传入错误时记为失败。 */
function endSpan(span, { error = null, attributes = {} } = {}) {
  if (!span) return;
  try {
    for (const [key, value] of Object.entries(attributes))
      if (value !== undefined && value !== null) span.setAttribute(key, value);
    if (error) {
      span.recordException(error);
      span.setStatus({
        code: api.SpanStatusCode.ERROR,
        message: String(error?.message || error),
      });
    }
    span.end();
  } catch {
    // 追踪出错不影响业务
  }
}

/**
 * 在一个子 span 中执行 fn，fn 内发起的调用以它为父级。fn 抛错时记录到 span 并原样抛出。
 * @template T
 * @param {string} name
 * @param {Record<string, string|number|boolean>} attributes
 * @param {(span: import("@opentelemetry/api").Span|null) => Promise<T>|T} fn
 * @returns {Promise<T>}
 */
async function withSpan(name, attributes, fn) {
  if (!provider) return fn(null);
  return tracer().startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      span.recordException(error);
      span.setStatus({
        code: api.SpanStatusCode.ERROR,
        message: String(error?.message || error),
      });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** 当前活动 span 的追踪 ID；没有时为 null。 */
function currentTraceId() {
  const context = api.trace.getSpan(api.context.active())?.spanContext();
  return context && api.isSpanContextValid(context) ? context.traceId : null;
}

module.exports = {
  initTracing,
  shutdownTracing,
  isTracingEnabled,
  startHttpSpan,
  endHttpSpan,
  withHttpSpanContext,
  startSpan,
  endSpan,
  withSpan,
  currentTraceId,
};
