/**
 * 关联 ID 中间件（KTD5），挂在 server/index.js 的最前面。同时负责每个请求的 HTTP 指标
 * （KTD6）与追踪根 span（KTD7）。
 *
 * - 每个请求由服务端生成自己的 UUID 作为关联 ID：写入响应头 X-Request-Id 与
 *   response.locals.requestId，并在请求上下文中贯穿日志、审计事件与错误响应。
 * - 入站的 X-Request-Id 符合安全格式（8 到 128 个字母、数字、点、下划线或连字符）时，
 *   只作为 clientRequestId 记入日志，并在响应头 X-Client-Request-Id 中原样返回；
 *   不作为关联 ID，也不进入审计记录。不符合格式（含换行、超长、重复的头）时丢弃。
 * - 每个 /api 请求结束时记录 HTTP 指标；JSON 日志模式下另写一条访问日志：路由模板、
 *   状态码、耗时、入口与用户 ID。只记录路由模板，不记录具体路径与查询串，避免把 ID 或
 *   邀请码写进日志与指标标签。存活与就绪检查由编排频繁调用，不计入。
 * - 启用追踪时为请求开始根 span（沿用合法的入站 traceparent），追踪 ID 写入请求上下文。
 */
const {
  createRequestContext,
  runWithContext,
  bindEmitterToContext,
} = require("./requestContext");
const { jsonLogsEnabled, logStructured } = require("../logger");
const { recordHttpRequest } = require("./metrics");
const {
  startHttpSpan,
  endHttpSpan,
  withHttpSpanContext,
} = require("./tracing");

const SAFE_CLIENT_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;
// 存活与就绪检查由编排每隔几秒调用一次，不写访问日志、不计入请求指标
const PROBE_REQUESTS = new Set(["GET /api/ping", "GET /api/ready"]);

/**
 * @param {unknown} value - 入站请求头 X-Request-Id 的值
 * @returns {string|null} 格式合法时原样返回，否则 null
 */
function clientRequestIdFrom(value) {
  return typeof value === "string" && SAFE_CLIENT_REQUEST_ID.test(value)
    ? value
    : null;
}

function pathOf(request) {
  return String(request.originalUrl || request.url || "").split("?")[0];
}

/** 入口：开发者 API、嵌入组件、agent WebSocket，其余为网页。 */
function entryOf(request) {
  const path = pathOf(request);
  if (path === "/api/v1" || path.startsWith("/api/v1/")) return "api";
  if (path.startsWith("/api/embed/")) return "embed";
  if (path.startsWith("/api/agent-invocation/")) return "agent_ws";
  return "web";
}

/**
 * 记录匹配到的路由模板（例如 /api/workspace/:slug/stream-chat）。
 * 在 Express 设置 req.route 的那一刻记下当时的挂载前缀：错误交给 app 级的错误处理时，
 * Express 已经退出子路由并恢复了 req.baseUrl，结束时再拼就会丢掉 /api。
 * @returns {() => string|null} 读取模板；没有匹配到路由时为 null
 */
function trackRouteTemplate(request) {
  let route;
  let template = null;
  Object.defineProperty(request, "route", {
    configurable: true,
    enumerable: true,
    get() {
      return route;
    },
    set(value) {
      route = value;
      if (typeof value?.path === "string")
        template = `${request.baseUrl || ""}${value.path}`;
    },
  });
  return () => template;
}

/** 请求结束时结束根 span，并为 /api 请求记录指标与（JSON 模式下的）访问日志。 */
function observeOnFinish(request, response, context, httpSpan) {
  const startedAt = process.hrtime.bigint();
  const routeTemplate = trackRouteTemplate(request);
  const accessLog = jsonLogsEnabled();
  let finished = false;
  const finish = (aborted) => {
    if (finished) return;
    finished = true;
    const route = routeTemplate();
    const status = response.statusCode;
    endHttpSpan(httpSpan, { route, status, aborted });
    const path = pathOf(request);
    if (!path.startsWith("/api/")) return;
    if (PROBE_REQUESTS.has(`${request.method} ${path}`)) return;
    const elapsedNs = process.hrtime.bigint() - startedAt;
    recordHttpRequest({
      method: request.method,
      route: route ?? "unmatched",
      status,
      durationSeconds: Number(elapsedNs) / 1e9,
    });
    if (!accessLog) return;
    logStructured(
      "info",
      "http_request",
      {
        method: request.method,
        route,
        status,
        duration_ms: Number(elapsedNs / 1000000n),
        entry: context.entry,
        user_id: response.locals?.user?.id ?? context.userId ?? null,
        aborted,
      },
      context
    );
  };
  response.once("finish", () => finish(false));
  response.once("close", () => finish(!response.writableFinished));
}

function requestIdMiddleware(request, response, next) {
  const context = createRequestContext({
    entry: entryOf(request),
    clientRequestId: clientRequestIdFrom(request.headers["x-request-id"]),
  });
  response.locals.requestId = context.requestId;
  response.locals.requestContext = context;
  response.setHeader("X-Request-Id", context.requestId);
  if (context.clientRequestId)
    response.setHeader("X-Client-Request-Id", context.clientRequestId);
  const httpSpan = startHttpSpan(request);
  if (httpSpan) context.traceId = httpSpan.span.spanContext().traceId;
  observeOnFinish(request, response, context, httpSpan);
  withHttpSpanContext(httpSpan, () =>
    runWithContext(context, () => {
      // 让流事件的监听器（上传解析、响应结束）也运行在这个请求的上下文里
      bindEmitterToContext(request);
      bindEmitterToContext(response);
      next();
    })
  );
}

module.exports = {
  requestIdMiddleware,
  clientRequestIdFrom,
  entryOf,
};
