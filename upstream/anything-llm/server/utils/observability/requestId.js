/**
 * 关联 ID 中间件（KTD5），挂在 server/index.js 的最前面。
 *
 * - 每个请求由服务端生成自己的 UUID 作为关联 ID：写入响应头 X-Request-Id 与
 *   response.locals.requestId，并在请求上下文中贯穿日志、审计事件与错误响应。
 * - 入站的 X-Request-Id 符合安全格式（8 到 128 个字母、数字、点、下划线或连字符）时，
 *   只作为 clientRequestId 记入日志，并在响应头 X-Client-Request-Id 中原样返回；
 *   不作为关联 ID，也不进入审计记录。不符合格式（含换行、超长、重复的头）时丢弃。
 * - JSON 日志模式下，每个 /api 请求结束时写一条访问日志：路由模板、状态码、耗时、
 *   入口与用户 ID。只记录路由模板，不记录具体路径与查询串，避免把 ID 或邀请码写进日志。
 */
const {
  createRequestContext,
  runWithContext,
  bindEmitterToContext,
} = require("./requestContext");
const { jsonLogsEnabled, logStructured } = require("../logger");

const SAFE_CLIENT_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;
// 存活检查由编排每隔几秒调用一次，不写访问日志
const ACCESS_LOG_SKIP = new Set(["GET /api/ping"]);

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

function logAccessOnFinish(request, response, context) {
  const startedAt = process.hrtime.bigint();
  const routeTemplate = trackRouteTemplate(request);
  let logged = false;
  const finish = (aborted) => {
    if (logged) return;
    logged = true;
    const path = pathOf(request);
    if (!path.startsWith("/api/")) return;
    if (ACCESS_LOG_SKIP.has(`${request.method} ${path}`)) return;
    logStructured(
      "info",
      "http_request",
      {
        method: request.method,
        route: routeTemplate(),
        status: response.statusCode,
        duration_ms: Number((process.hrtime.bigint() - startedAt) / 1000000n),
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
  if (jsonLogsEnabled()) logAccessOnFinish(request, response, context);
  runWithContext(context, () => {
    // 让流事件的监听器（上传解析、响应结束）也运行在这个请求的上下文里
    bindEmitterToContext(request);
    bindEmitterToContext(response);
    next();
  });
}

module.exports = {
  requestIdMiddleware,
  clientRequestIdFrom,
  entryOf,
};
