const { ApiKey } = require("../models/apiKeys");
const { EventLogs } = require("../models/eventLogs");
const { reqBody, userFromSession } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  strictMultiUserRoleValid,
  ROLES,
} = require("../utils/middleware/multiUserProtected");

// Every role may manage its own keys, but only in multi-user mode.
const ANY_SIGNED_IN_USER = [ROLES.admin, ROLES.manager, ROLES.default];

/**
 * Self-service developer API keys. In multi-user mode any signed-in user can list,
 * create and revoke their own keys; a key always acts as the user that owns it, so
 * the developer API and tools like the CLI get exactly that user's permissions.
 */
function userApiKeyEndpoints(app) {
  if (!app) return;

  app.get(
    "/user/api-keys",
    [validatedRequest, strictMultiUserRoleValid(ANY_SIGNED_IN_USER)],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const apiKeys = await ApiKey.forUser(user.id);
        response.status(200).json({ apiKeys, error: null });
      } catch (e) {
        console.error(e);
        response
          .status(500)
          .json({ apiKeys: [], error: "Could not list keys." });
      }
    }
  );

  app.post(
    "/user/api-keys/new",
    [validatedRequest, strictMultiUserRoleValid(ANY_SIGNED_IN_USER)],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const { name = null } = reqBody(request);
        const { apiKey, error } = await ApiKey.create({
          name,
          userId: user.id,
          createdBy: user.id,
        });
        if (apiKey) {
          await EventLogs.logEvent(
            "api_key_created",
            {
              createdBy: user.username,
              owner: user.username,
              name: apiKey.name,
            },
            user.id
          );
        }
        // The secret is part of this response only; it is never shown again.
        response.status(apiKey ? 200 : 500).json({ apiKey, error });
      } catch (e) {
        console.error(e);
        response
          .status(500)
          .json({ apiKey: null, error: "Could not create key." });
      }
    }
  );

  app.delete(
    "/user/api-keys/:id",
    [validatedRequest, strictMultiUserRoleValid(ANY_SIGNED_IN_USER)],
    async (request, response) => {
      try {
        const { id } = request.params;
        if (!id || isNaN(Number(id))) return response.sendStatus(400).end();

        const user = await userFromSession(request, response);
        // Acting as the key's owner: even administrators only revoke their own keys
        // here and use the admin endpoint for everyone else's.
        const { success, error } = await ApiKey.revoke(Number(id), {
          id: user.id,
        });
        if (!success) return response.status(404).json({ success, error });

        await EventLogs.logEvent(
          "api_key_deleted",
          { deletedBy: user.username, keyId: Number(id) },
          user.id
        );
        response.status(200).json({ success: true, error: null });
      } catch (e) {
        console.error(e);
        response
          .status(500)
          .json({ success: false, error: "Could not revoke key." });
      }
    }
  );
}

module.exports = { userApiKeyEndpoints };
