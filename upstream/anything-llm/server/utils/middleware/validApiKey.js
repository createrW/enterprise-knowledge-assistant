const { ApiKey } = require("../../models/apiKeys");
const { User } = require("../../models/user");
const { multiUserModeOrReject } = require("../security/multiUserMode");
const {
  logApiAuthRejection,
  presentedKeyPrefix,
} = require("../security/auditActor");
const { annotateContext } = require("../observability/requestContext");
const { markUnknownApiKey } = require("../security/rateLimits");

/**
 * 通过 bearer API key 认证开发者 API 请求。
 *
 * 多用户模式下，一个 key 只对应一个用户的凭证：请求以该用户
 * （`response.locals.user`）身份运行；当 key 没有所属用户、所属用户已被停用，
 * 或该 key 是所属用户尚未经管理员确认的旧 key 时，返回 401 拒绝。
 * 未知或已撤销的 key 仍返回 403。
 * 单用户模式行为不变：任何有效 key 都被接受。
 * 无法读取是否处于多用户模式时返回 503，不回落为单用户语义（KTD4）。
 */
async function validApiKey(request, response, next) {
  const multiUserMode = await multiUserModeOrReject(response);
  if (multiUserMode === null) return;
  response.locals.multiUserMode = multiUserMode;
  try {
    await authenticateApiKey(request, response, next, multiUserMode);
  } catch (error) {
    next(error);
  }
}

async function authenticateApiKey(request, response, next, multiUserMode) {
  const auth = request.header("Authorization");
  const bearerKey = auth ? auth.split(" ")[1] : null;
  if (!bearerKey) {
    logApiAuthRejection("missing_key", request);
    response.status(403).json({
      error: "No valid api key found.",
    });
    return;
  }

  const apiKey = await ApiKey.findBySecret(bearerKey);
  if (!apiKey) {
    // 未知 key 计入 /v1 的限流（KTD17）；停用、所属用户被停用等 401 不计入
    markUnknownApiKey(response);
    logApiAuthRejection("unknown_key", request, {
      keyPrefix: presentedKeyPrefix(bearerKey),
    });
    response.status(403).json({
      error: "No valid api key found.",
    });
    return;
  }

  const rejected = (reason) =>
    logApiAuthRejection(reason, request, {
      keyPrefix: apiKey.secretPrefix,
      userId: apiKey.userId,
    });

  if (multiUserMode) {
    if (!apiKey.userId || !apiKey.user) {
      rejected("key_without_owner");
      response.status(401).json({
        error:
          "This API key is not associated with a user. Ask an administrator to issue you a new key.",
      });
      return;
    }

    if (apiKey.user.suspended) {
      rejected("owner_suspended");
      response.status(401).json({
        error: "User is suspended from system",
      });
      return;
    }

    if (apiKey.legacyDisabled) {
      rejected("legacy_key_unconfirmed");
      response.status(401).json({
        error:
          "This API key was created before keys were tied to users and is disabled until an administrator confirms its owner.",
      });
      return;
    }

    response.locals.user = User.filterFields(apiKey.user);
  }

  response.locals.apiKey = ApiKey.filterFields(apiKey);
  // 之后的日志带上调用者与 key 前缀（不是 key 本身）
  annotateContext({
    userId: response.locals.user?.id ?? null,
    keyPrefix: apiKey.secretPrefix ?? null,
  });
  ApiKey.touchLastUsed(apiKey);
  next();
}

module.exports = {
  validApiKey,
};
