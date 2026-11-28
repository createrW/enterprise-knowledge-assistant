/**
 * 异步路由的错误兜底（KTD3）。
 *
 * Express 4 不会处理 async 中间件或处理函数返回的拒绝：请求会一直挂起，
 * 拒绝变成进程级的 unhandledRejection。`asyncRoute` 把拒绝交给
 * `next(error)`，由挂在全部路由之后的 `httpErrorHandler` 统一响应。
 */

/**
 * 可以原样告诉调用方的请求错误（4xx）。其他错误一律按 500 处理，
 * 响应里不带错误信息与堆栈。
 */
class HttpError extends Error {
  /**
   * @param {number} status - 4xx 状态码
   * @param {string} message - 返回给调用方的说明
   */
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

/**
 * 当前请求的关联 ID；U9 接入请求上下文之前为 null。
 * @param {import("express").Response} response
 * @returns {string|null}
 */
function requestIdOf(response) {
  return response?.locals?.requestId ?? null;
}

/**
 * 包装异步中间件或处理函数，使抛出的错误与返回的拒绝都进入 `next(error)`。
 * 包装后的函数保留原函数名，参数个数固定为 3，Express 不会把它当成错误处理中间件。
 * @param {(request, response, next) => any} handler
 * @returns {(request, response, next) => void}
 */
function asyncRoute(handler) {
  if (typeof handler !== "function")
    throw new TypeError("asyncRoute expects a function");
  const wrapped = function (request, response, next) {
    let result;
    try {
      result = handler(request, response, next);
    } catch (error) {
      next(error);
      return;
    }
    if (result && typeof result.then === "function") {
      result.then(undefined, (error) =>
        next(error ?? new Error("Route rejected without a reason"))
      );
    }
  };
  Object.defineProperty(wrapped, "name", { value: handler.name || "route" });
  return wrapped;
}

function pathWithoutQuery(request) {
  return String(request?.originalUrl || request?.url || "").split("?")[0];
}

/**
 * 统一错误处理中间件，挂在全部路由之后、`app.all("*")` 之前。
 * 响应体只有 `{ error, requestId }`；堆栈只写服务端日志。
 */
function httpErrorHandler(error, request, response, next) {
  // 已经开始写响应（例如流式输出中途出错）时只能交给 Express 默认处理：断开连接。
  if (response.headersSent) return next(error);
  const requestId = requestIdOf(response);

  if (error instanceof HttpError && error.status >= 400 && error.status < 500)
    return response
      .status(error.status)
      .json({ error: error.message, requestId });

  // body-parser 等依赖用 http-errors 标记的客户端错误。
  if (error?.type === "entity.too.large")
    return response
      .status(413)
      .json({ error: "Request payload too large.", requestId });
  if (
    error?.expose === true &&
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status < 500
  )
    return response
      .status(error.status)
      .json({ error: "Invalid request.", requestId });

  console.error(
    `[http] ${request?.method} ${pathWithoutQuery(request)} failed` +
      (requestId ? ` (requestId=${requestId})` : ""),
    error?.stack || error
  );
  return response
    .status(500)
    .json({ error: "Internal server error.", requestId });
}

module.exports = {
  HttpError,
  asyncRoute,
  httpErrorHandler,
  requestIdOf,
};
