const { ApiKey } = require("../models/apiKeys");
const { EventLogs } = require("../models/eventLogs");
const { reqBody, userFromSession } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  strictMultiUserRoleValid,
  ROLES,
} = require("../utils/middleware/multiUserProtected");

// 每种角色都可以管理自己的密钥，但仅限多用户模式。
const ANY_SIGNED_IN_USER = [ROLES.admin, ROLES.manager, ROLES.default];

/**
 * 自助开发者 API key。多用户模式下，任何已登录用户都可以列出、创建和撤销自己的密钥；
 * 密钥始终以其所有者的身份运行，
 * 因此开发者 API 和 CLI 等工具获得的正是该用户的权限。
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
        const { apiKey, error, reason } = await ApiKey.create({
          name,
          userId: user.id,
          createdBy: user.id,
        });
        if (!apiKey)
          return response
            .status(reason === "internal" ? 500 : 400)
            .json({ apiKey: null, error });
        await EventLogs.logEvent(
          "api_key_created",
          {
            createdBy: user.username,
            owner: user.username,
            name: apiKey.name,
          },
          user.id
        );
        // 密钥明文仅出现在本次响应中，之后不再显示。
        response.status(200).json({ apiKey, error: null });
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
        // 以密钥所有者的身份操作：即使是管理员，在此也只能撤销自己的密钥，
        // 撤销其他人的密钥须使用管理端点。
        const { success, error, reason } = await ApiKey.revoke(Number(id), {
          id: user.id,
        });
        if (!success)
          return response
            .status(reason === "not_found" ? 404 : 500)
            .json({ success, error });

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
