const {
  BrowserExtensionApiKey,
} = require("../../models/browserExtensionApiKey");
const { User } = require("../../models/user");
const { ROLES } = require("./multiUserProtected");
const { multiUserModeOrReject } = require("../security/multiUserMode");

async function validBrowserExtensionApiKey(request, response, next) {
  // 读取失败时返回 503，不回落为单用户语义（KTD4）。
  const multiUserMode = await multiUserModeOrReject(response);
  if (multiUserMode === null) return;
  response.locals.multiUserMode = multiUserMode;

  const auth = request.header("Authorization");
  const bearerKey = auth ? auth.split(" ")[1] : null;
  if (!bearerKey) {
    response.status(403).json({
      error: "No valid API key found.",
    });
    return;
  }

  const apiKey = await BrowserExtensionApiKey.validate(bearerKey);
  if (!apiKey) {
    response.status(403).json({
      error: "No valid API key found.",
    });
    return;
  }

  if (multiUserMode) {
    const user = await User.get({ id: apiKey.user_id });
    if (!user) {
      response.status(403).json({
        error: "User not found.",
      });
      return;
    }

    if (user.suspended) {
      response.status(401).json({
        error: "User is suspended from system",
      });
      return;
    }

    if (![ROLES.admin, ROLES.manager].includes(user.role)) {
      response.status(403).json({
        error: "User does not have permission to use this API key.",
      });
      return;
    }

    response.locals.user = user;
  }

  response.locals.apiKey = apiKey;
  next();
}

module.exports = { validBrowserExtensionApiKey };
