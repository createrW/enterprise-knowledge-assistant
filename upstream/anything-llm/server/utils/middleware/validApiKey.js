const { ApiKey } = require("../../models/apiKeys");
const { SystemSettings } = require("../../models/systemSettings");
const { User } = require("../../models/user");

/**
 * Authenticates developer API requests by their bearer API key.
 *
 * In multi-user mode a key is a credential for exactly one user: the request runs as
 * that user (`response.locals.user`) and is rejected with 401 when the key has no
 * owner, the owner is suspended, or the key is a legacy key whose owner has not been
 * confirmed by an administrator. Unknown or revoked keys keep returning 403.
 * Single-user mode behaves as before: any valid key is accepted.
 */
async function validApiKey(request, response, next) {
  const multiUserMode = await SystemSettings.isMultiUserMode();
  response.locals.multiUserMode = multiUserMode;

  const auth = request.header("Authorization");
  const bearerKey = auth ? auth.split(" ")[1] : null;
  if (!bearerKey) {
    response.status(403).json({
      error: "No valid api key found.",
    });
    return;
  }

  const apiKey = await ApiKey.findBySecret(bearerKey);
  if (!apiKey) {
    response.status(403).json({
      error: "No valid api key found.",
    });
    return;
  }

  if (multiUserMode) {
    if (!apiKey.userId || !apiKey.user) {
      response.status(401).json({
        error:
          "This API key is not associated with a user. Ask an administrator to issue you a new key.",
      });
      return;
    }

    if (apiKey.user.suspended) {
      response.status(401).json({
        error: "User is suspended from system",
      });
      return;
    }

    if (apiKey.legacyDisabled) {
      response.status(401).json({
        error:
          "This API key was created before keys were tied to users and is disabled until an administrator confirms its owner.",
      });
      return;
    }

    response.locals.user = User.filterFields(apiKey.user);
  }

  response.locals.apiKey = ApiKey.filterFields(apiKey);
  ApiKey.touchLastUsed(apiKey);
  next();
}

module.exports = {
  validApiKey,
};
