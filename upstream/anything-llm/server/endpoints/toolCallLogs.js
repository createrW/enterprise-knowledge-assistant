const { ToolCallLog } = require("../models/toolCallLog");
const { userFromSession, multiUserMode } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  flexUserRoleValid,
  ROLES,
} = require("../utils/middleware/multiUserProtected");

/**
 * MCP 工具调用的调用记录（KTD10）。用户只能读取自己的记录；
 * 管理员可读取所有人的记录（可按用户和状态过滤），
 * 或用 `scope=mine` 只读取自己的记录。
 * 可见性规则在 `ToolCallLog.listVisibleTo` 中，`/v1/tool-call-logs` 共用同一实现。
 */
function toolCallLogEndpoints(app) {
  if (!app) return;

  app.get(
    "/tool-call-logs",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const result = await ToolCallLog.listVisibleTo({
          user,
          multiUser: !!multiUserMode(response),
          query: request.query,
        });
        response.status(200).json(result);
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );
}

module.exports = { toolCallLogEndpoints };
