const { EventLogs } = require("../../models/eventLogs");

/**
 * 开发者 API（/v1）的审计操作者（R8）。
 *
 * key 已经绑定到用户，管理操作的审计事件应当记录“谁用哪把 key 做的”：
 * 事件的 userId 为 key 所属用户，元数据带 key 前缀（与界面展示的前缀相同，不是机密）。
 */

/**
 * @param {import("express").Response} response
 * @returns {{userId: number|null, apiKeyPrefix: string|null}}
 */
function apiAuditActor(response) {
  const locals = response?.locals || {};
  return {
    userId: locals.user?.id ?? null,
    apiKeyPrefix: locals.apiKey?.secretPrefix ?? null,
  };
}

/**
 * 写一条带操作者的 /v1 审计事件。EventLogs 自身不会抛错，写入失败只记日志。
 * @param {string} event
 * @param {object} metadata
 * @param {import("express").Response} response
 */
async function logApiEvent(event, metadata = {}, response) {
  const { userId, apiKeyPrefix } = apiAuditActor(response);
  return await EventLogs.logEvent(
    event,
    { ...metadata, via: "api", apiKeyPrefix },
    userId
  );
}

const AUDITED_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * 只记录路由参数（工作区 slug、用户 id、MCP 服务名等标识），不记录请求体：
 * 请求体里可能有口令与凭证。
 */
function auditedParams(request) {
  const params = {};
  for (const [key, value] of Object.entries(request?.params || {}))
    params[key] = String(value).slice(0, 200);
  return params;
}

/**
 * `apiAccess.admin` 链上的审计中间件：通过管理员校验的变更请求在响应结束时
 * 写一条 `api_admin_request` 事件（方法、路由模板、路由参数、状态码、操作者）。
 * 客户端中途断开时状态码记为 null，事件照写，因为处理函数可能已经产生了副作用。
 */
function apiAdminAudit(request, response, next) {
  if (AUDITED_METHODS.has(request.method)) {
    response.once("close", () => {
      // 事件回调里抛出的异常会成为 uncaughtException，因此整体兜住。
      try {
        logApiEvent(
          "api_admin_request",
          {
            method: request.method,
            route: request.route?.path ?? null,
            params: auditedParams(request),
            status: response.writableFinished ? response.statusCode : null,
          },
          response
        ).catch(() => {});
      } catch (error) {
        console.error("[audit] failed to record an admin request:", error);
      }
    });
  }
  next();
}

/**
 * /v1 认证与访问级别拒绝的结构化日志（不记录完整 key，只记前缀与原因）。
 * @param {string} reason
 * @param {import("express").Request} request
 * @param {{keyPrefix?: string|null, userId?: number|null}} [details]
 */
// 越权（已认证但不可访问）的拒绝原因；其余原因都是认证失败
const AUTHZ_REJECTIONS = new Set(["admin_required"]);

function logApiAuthRejection(reason, request, details = {}) {
  // 记录失败不能改变鉴权结果，因此这里吞掉一切异常。
  try {
    const metrics = require("../observability/metrics");
    if (AUTHZ_REJECTIONS.has(reason)) metrics.recordAuthzDenial("v1", reason);
    else metrics.recordAuthFailure("api_key", reason);
  } catch {
    // 忽略
  }
  try {
    console.warn(
      `[api-auth] rejected ${JSON.stringify({
        reason,
        method: request?.method ?? null,
        path: String(request?.originalUrl || request?.url || "").split("?")[0],
        keyPrefix: details.keyPrefix ?? null,
        userId: details.userId ?? null,
      })}`
    );
  } catch {
    // 忽略
  }
}

/**
 * 客户端出示的 key 的前缀（与界面展示的前缀规则相同）；无法计算时为 null。
 * @param {string} secret
 * @returns {string|null}
 */
function presentedKeyPrefix(secret) {
  try {
    const { ApiKey } = require("../../models/apiKeys");
    return ApiKey.secretPrefix(secret);
  } catch {
    return null;
  }
}

module.exports = {
  apiAuditActor,
  apiAdminAudit,
  logApiEvent,
  logApiAuthRejection,
  presentedKeyPrefix,
};
