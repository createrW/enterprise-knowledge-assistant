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
const MCPCompatibilityLayer = require("../utils/MCP");

/**
 * 每个用户为 `per_user` MCP 服务器配置的自有凭证（KTD10）。凭证可以设置、替换和删除，
 * 但绝不返回：所有响应只说明是否已配置。管理员可以看到谁已配置。
 */
function mcpCredentialEndpoints(app) {
  if (!app) return;

  // 用户可以为其持有凭证的服务器（在用户某个工作区中被允许的 per_user 服务器），
  // 以及是否已配置凭证。unavailable 为 true 表示这个服务的 MCP 配置此刻不可用、它的调用会被
  // 拒绝：此时 configured 与 needsReconfirm 只描述已保存的凭证（后者无从比较，为 false），
  // 界面不应把它显示为可用。
  app.get(
    "/mcp-credentials",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        if (!user) return response.status(200).json({ servers: [] });
        const names = await credentialServersFor(user);
        // 不是给 server 当前地址确认的凭证（地址变更后，以及旧数据）标记为需要重新确认（U6）。
        const layer = new MCPCompatibilityLayer();
        const resets = new Map();
        const urlHashes = new Map();
        const unavailable = new Set();
        for (const name of names) {
          try {
            const policy = layer.toolPolicy(name);
            if (policy.credentialsResetAt)
              resets.set(name, policy.credentialsResetAt);
            urlHashes.set(name, policy.urlHash);
          } catch {
            // 与调用路径一致：toolPolicy 抛出，这个服务的调用就会被 mcp_config_unavailable 拒绝。
            unavailable.add(name);
          }
        }
        const statuses = await UserMcpCredential.statusFor(
          user.id,
          names,
          resets,
          urlHashes
        );
        const servers = statuses.map((status) => ({
          ...status,
          unavailable: unavailable.has(status.serverName),
        }));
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
        // 凭证绑定到此刻 server 配置里的地址。
        const { urlHash } = new MCPCompatibilityLayer().toolPolicy(serverName);
        const { ok, error } = await UserMcpCredential.set(
          user.id,
          serverName,
          credential,
          { serverUrlHash: urlHash }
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
