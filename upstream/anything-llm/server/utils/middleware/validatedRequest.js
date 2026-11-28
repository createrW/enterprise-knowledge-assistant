const { User } = require("../../models/user");
const { EncryptionManager } = require("../EncryptionManager");
const { decodeJWT } = require("../http");
const { UserMetaCache } = require("../userLocale");
const { multiUserModeOrReject } = require("../security/multiUserMode");
const { annotateContext } = require("../observability/requestContext");
const EncryptionMgr = new EncryptionManager();

/**
 * 网页会话鉴权。无法读取是否处于多用户模式时返回 503，
 * 不回落为单用户语义（KTD4）；其余意外异常交给统一错误处理（KTD3）。
 */
async function validatedRequest(request, response, next) {
  const multiUserMode = await multiUserModeOrReject(response);
  if (multiUserMode === null) return;
  response.locals.multiUserMode = multiUserMode;
  try {
    if (multiUserMode)
      return await validateMultiUserRequest(request, response, next);
    return validateSingleUserRequest(request, response, next);
  } catch (error) {
    next(error);
  }
}

function validateSingleUserRequest(request, response, next) {
  // When in development passthrough auth token for ease of development.
  // Or if the user simply did not set an Auth token or JWT Secret
  if (
    process.env.NODE_ENV === "development" ||
    !process.env.AUTH_TOKEN ||
    !process.env.JWT_SECRET
  ) {
    UserMetaCache.setFromRequest(request);
    next();
    return;
  }

  const auth = request.header("Authorization");
  const token = auth ? auth.split(" ")[1] : null;

  if (!token) {
    response.status(401).json({
      error: "No auth token found.",
    });
    return;
  }

  const { p } = decodeJWT(token);

  if (p === null || !/\w{32}:\w{32}/.test(p)) {
    response.status(401).json({
      error: "Token expired or failed validation.",
    });
    return;
  }

  if (!singleUserTokenValid(token)) {
    response.status(401).json({
      error: "Invalid auth credentials.",
    });
    return;
  }

  UserMetaCache.setFromRequest(request);
  next();
}

/**
 * 单用户密码模式的会话 token 是否有效。
 * 自本注释的 blame 记录起，我们就用持久化的 encryptionManager PEM 加密 JWT 的 `p` 属性，
 * 避免把 `p` 以明文存放在 JWT 中，那样可能不安全。因此，`p` 值无效、
 * 不匹配该正则的现有 JWT 会被判定为无效，使其登出并被迫重新登录以获取加密后的 token。
 * @param {string} token
 * @returns {boolean}
 */
function singleUserTokenValid(token) {
  const bcrypt = require("bcryptjs");
  const { p } = decodeJWT(token);
  if (p === null || !/\w{32}:\w{32}/.test(p)) return false;
  return bcrypt.compareSync(
    EncryptionMgr.decrypt(p),
    bcrypt.hashSync(process.env.AUTH_TOKEN, 10)
  );
}

async function validateMultiUserRequest(request, response, next) {
  const auth = request.header("Authorization");
  const token = auth ? auth.split(" ")[1] : null;

  if (!token) {
    response.status(401).json({
      error: "No auth token found.",
    });
    return;
  }

  const valid = decodeJWT(token);
  if (!valid || !valid.id) {
    response.status(401).json({
      error: "Invalid auth token.",
    });
    return;
  }

  const user = await User.get({ id: valid.id });
  if (!user) {
    response.status(401).json({
      error: "Invalid auth for user.",
    });
    return;
  }

  if (user.suspended) {
    response.status(401).json({
      error: "User is suspended from system",
    });
    return;
  }

  response.locals.user = user;
  // 之后的日志带上用户 ID
  annotateContext({ userId: user.id });
  UserMetaCache.setFromRequest(request, user.id);
  next();
}

module.exports = {
  validatedRequest,
  singleUserTokenValid,
};
