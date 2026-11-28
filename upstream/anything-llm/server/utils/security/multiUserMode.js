const { SystemSettings } = require("../../models/systemSettings");
const { requestIdOf } = require("../http/asyncRoute");

/**
 * 鉴权路径专用的多用户模式读取（KTD4）。
 *
 * 上游的 `SystemSettings.isMultiUserMode()` 在数据库出错时返回 false，
 * 鉴权中间件随之走单用户分支：不再要求用户身份，`/v1` 的访问级别全部放行。
 * 这里读取失败直接抛出，由调用方拒绝请求（HTTP 503 或拒绝握手）。
 */
class MultiUserModeUnavailableError extends Error {
  constructor(cause) {
    super("Unable to determine whether multi-user mode is enabled.");
    this.name = "MultiUserModeUnavailableError";
    this.cause = cause;
  }
}

/**
 * @returns {Promise<boolean>}
 * @throws {MultiUserModeUnavailableError} 读取失败时
 */
async function readMultiUserModeStrict() {
  try {
    return Boolean(await SystemSettings.isMultiUserMode({ failClosed: true }));
  } catch (error) {
    throw new MultiUserModeUnavailableError(error);
  }
}

function respondAuthUnavailable(response) {
  if (response.headersSent) return;
  response.set("Retry-After", "5");
  response.status(503).json({
    error: "Authentication is temporarily unavailable. Please retry later.",
    requestId: requestIdOf(response),
  });
}

/**
 * 中间件用：返回多用户模式；读取失败时已响应 503 并返回 null，调用方直接 return。
 * @param {import("express").Response} response
 * @returns {Promise<boolean|null>}
 */
async function multiUserModeOrReject(response) {
  try {
    return await readMultiUserModeStrict();
  } catch (error) {
    console.error(
      "[auth] multi-user mode unavailable, request rejected:",
      error.cause?.message || error.message
    );
    respondAuthUnavailable(response);
    return null;
  }
}

module.exports = {
  MultiUserModeUnavailableError,
  readMultiUserModeStrict,
  multiUserModeOrReject,
  respondAuthUnavailable,
};
