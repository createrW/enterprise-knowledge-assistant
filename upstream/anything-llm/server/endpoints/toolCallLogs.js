const { ToolCallLog } = require("../models/toolCallLog");
const { User } = require("../models/user");
const { userFromSession, multiUserMode } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  flexUserRoleValid,
  ROLES,
} = require("../utils/middleware/multiUserProtected");

/**
 * The audit log of MCP tool calls (KTD10). Users read only their own records;
 * administrators read everyone's (filtered by user and status), or only their
 * own with `scope=mine`.
 */
function toolCallLogEndpoints(app) {
  if (!app) return;

  app.get(
    "/tool-call-logs",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const multiUser = multiUserMode(response);
        const {
          page = 1,
          status = null,
          userId = null,
          scope = null,
        } = request.query;
        const isAdmin =
          (!multiUser || user?.role === ROLES.admin) && scope !== "mine";
        const result = await ToolCallLog.list({
          user: multiUser ? user : null,
          isAdmin,
          userId: isAdmin ? userId : null,
          status,
          page,
        });

        let logs = result.logs;
        if (isAdmin && multiUser) {
          const ids = [
            ...new Set(logs.map((log) => log.userId).filter(Boolean)),
          ];
          const users = ids.length ? await User.where({ id: { in: ids } }) : [];
          const usernames = new Map(users.map((u) => [u.id, u.username]));
          logs = logs.map((log) => ({
            ...log,
            username: usernames.get(log.userId) ?? null,
          }));
        }
        response.status(200).json({
          ...result,
          logs,
          scope: isAdmin ? "all" : "mine",
          statuses: ToolCallLog.statuses,
        });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );
}

module.exports = { toolCallLogEndpoints };
