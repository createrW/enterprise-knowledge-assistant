const { SystemSettings } = require("../../models/systemSettings");
const { User } = require("../../models/user");
const { decodeJWT } = require("../http");
const { singleUserTokenValid } = require("../middleware/validatedRequest");

/**
 * Subprotocol the web app offers first when it opens an agent socket; the
 * session JWT follows it as a second subprotocol (KTD15). Browsers cannot set
 * headers on a WebSocket and the token must not go in the URL. The server only
 * ever echoes this name back, never the token.
 */
const AGENT_SOCKET_PROTOCOL = "anythingllm.jwt";

/**
 * The session JWT offered after AGENT_SOCKET_PROTOCOL, if any.
 * @param {import("http").IncomingMessage} request - the upgrade request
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
 * An agent invocation's socket may only be opened by the user who started it
 * (KTD15): the one-time UUID alone is not enough, since its holder could read
 * the session and answer its confirmation requests.
 * @param {import("http").IncomingMessage} request - the upgrade request
 * @param {{user_id: number|null}} invocation
 * @returns {Promise<boolean>}
 */
async function socketMayJoin(request, invocation) {
  const token = offeredSessionToken(request);
  if (!(await SystemSettings.isMultiUserMode())) {
    // Same as validatedRequest: no password (or development) means no session.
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
