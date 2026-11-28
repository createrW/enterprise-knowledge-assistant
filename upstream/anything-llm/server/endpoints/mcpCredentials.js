const { UserMcpCredential } = require("../models/userMcpCredential");
const { EventLogs } = require("../models/eventLogs");
const { User } = require("../models/user");
const { reqBody, userFromSession } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  flexUserRoleValid,
  ROLES,
} = require("../utils/middleware/multiUserProtected");
const { credentialServersFor } = require("../utils/MCP/access");

/**
 * 每个用户为 `per_user` MCP 服务器配置的自有凭证（KTD10）。凭证可以设置、替换和删除，
 * 但绝不返回：所有响应只说明是否已配置。管理员可以看到谁已配置。
 */
function mcpCredentialEndpoints(app) {
  if (!app) return;

  // 用户可以为其持有凭证的服务器（在用户某个工作区中被允许的 per_user 服务器），
  // 以及是否已配置凭证。
  app.get(
    "/mcp-credentials",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        if (!user) return response.status(200).json({ servers: [] });
        const names = await credentialServersFor(user);
        // server 地址变更后，旧凭证标记为需要重新确认（U6）。
        const MCPCompatibilityLayer = require("../utils/MCP");
        const layer = new MCPCompatibilityLayer();
        const resets = new Map();
        for (const name of names) {
          try {
            const resetAt = layer.toolPolicy(name).credentialsResetAt;
            if (resetAt) resets.set(name, resetAt);
          } catch {
            // 配置不可用时没有可比较的时间，按已配置展示；调用时仍会被拒绝
          }
        }
        const servers = await UserMcpCredential.statusFor(
          user.id,
          names,
          resets
        );
        response.status(200).json({ servers });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.put(
    "/mcp-credentials/:serverName",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const { serverName } = request.params;
        if (!user || !(await credentialServersFor(user)).includes(serverName))
          return response
            .status(404)
            .json({ configured: false, error: "No such tool service." });
        const { credential } = reqBody(request);
        const { ok, error } = await UserMcpCredential.set(
          user.id,
          serverName,
          credential
        );
        if (!ok) return response.status(400).json({ configured: false, error });
        await EventLogs.logEvent(
          "mcp_credential_saved",
          { serverName },
          user.id
        );
        response.status(200).json({ configured: true, error: null });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.delete(
    "/mcp-credentials/:serverName",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const { serverName } = request.params;
        const removed = user
          ? await UserMcpCredential.remove(user.id, serverName)
          : false;
        if (!removed)
          return response
            .status(404)
            .json({ configured: false, error: "No credential to delete." });
        await EventLogs.logEvent(
          "mcp_credential_deleted",
          { serverName },
          user.id
        );
        response.status(200).json({ configured: false, error: null });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  // 管理员：查看谁为哪个服务器配置了凭证（绝不返回凭证值）。
  app.get(
    "/admin/mcp-credentials",
    [validatedRequest, flexUserRoleValid([ROLES.admin])],
    async (_request, response) => {
      try {
        const configured = await UserMcpCredential.configuredAll();
        const users = await User.where({
          id: { in: [...new Set(configured.map((row) => row.userId))] },
        });
        const usernames = new Map(users.map((u) => [u.id, u.username]));
        response.status(200).json({
          credentials: configured.map((row) => ({
            ...row,
            username: usernames.get(row.userId) ?? null,
          })),
        });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );
}

module.exports = { mcpCredentialEndpoints };
