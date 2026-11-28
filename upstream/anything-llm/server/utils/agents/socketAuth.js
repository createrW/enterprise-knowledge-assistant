const { User } = require("../../models/user");
const { decodeJWT } = require("../http");
const { singleUserTokenValid } = require("../middleware/validatedRequest");
const { readMultiUserModeStrict } = require("../security/multiUserMode");

/**
 * web 应用打开 agent socket 时首先提供的 subprotocol；
 * 会话 JWT 作为第二个 subprotocol 紧随其后（KTD15）。浏览器无法为
 * WebSocket 设置 header，而 token 又不能放进 URL。服务端只会
 * 回传这个名称，绝不回传 token。
 */
const AGENT_SOCKET_PROTOCOL = "anythingllm.jwt";

/**
 * AGENT_SOCKET_PROTOCOL 之后提供的会话 JWT（若有）。
 * @param {import("http").IncomingMessage} request - 升级请求
 * @returns {string|null}
 */
function offeredSessionToken(request) {
  const offered = String(request?.headers?.["sec-websocket-protocol"] || "")
    .split(",")
    .map((protocol) => protocol.trim())
    .filter(Boolean);
  const index = offered.indexOf(AGENT_SOCKET_PROTOCOL);
  return index === -1 ? null : offered[index + 1] || null;
}

/**
 * agent invocation 的 socket 只能由发起它的用户打开（KTD15）：
 * 仅凭一次性 UUID 不够，因为持有者否则可以读取会话
 * 并回应其中的确认请求。
 * @param {import("http").IncomingMessage} request - 升级请求
 * @param {{user_id: number|null}} invocation
 * @returns {Promise<boolean>}
 */
async function socketMayJoin(request, invocation) {
  const token = offeredSessionToken(request);
  let multiUserMode;
  try {
    multiUserMode = await readMultiUserModeStrict();
  } catch (error) {
    // 无法确定是否处于多用户模式时拒绝握手，不回落为单用户语义（KTD4）。
    console.error(
      "[agent-socket] multi-user mode unavailable, socket refused:",
      error.cause?.message || error.message
    );
    return false;
  }
  if (!multiUserMode) {
    // 与 validatedRequest 一致：没有密码（或处于 development）则没有会话。
    if (
      process.env.NODE_ENV === "development" ||
      !process.env.AUTH_TOKEN ||
      !process.env.JWT_SECRET
    )
      return true;
    return !!token && singleUserTokenValid(token);
  }
  if (!token) return false;
  const claims = decodeJWT(token);
  if (!claims?.id) return false;
  const user = await User.get({ id: Number(claims.id) });
  if (!user || user.suspended) return false;
  return Number(invocation?.user_id) === user.id;
}

module.exports = { AGENT_SOCKET_PROTOCOL, offeredSessionToken, socketMayJoin };
