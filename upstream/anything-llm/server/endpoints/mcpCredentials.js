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
 * Each user's own credentials for `per_user` MCP servers (KTD10). Credentials
 * can be set, replaced and deleted but are never sent back: every response only
 * says whether one is configured. Administrators see who has configured one.
 */
function mcpCredentialEndpoints(app) {
  if (!app) return;

  // The servers the user can hold a credential for (per_user servers allowed in
  // one of the user's workspaces), and whether one is configured.
  app.get(
    "/mcp-credentials",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        if (!user) return response.status(200).json({ servers: [] });
        const names = await credentialServersFor(user);
        const servers = await UserMcpCredential.statusFor(user.id, names);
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

  // Administrators: who has configured a credential for which server (never the value).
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
