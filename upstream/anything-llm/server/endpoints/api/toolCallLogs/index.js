// 本项目新增的 /v1 工具调用记录读取路由，与 Web 端的 /tool-call-logs 行为一致。
const { ToolCallLog } = require("../../../models/toolCallLog");
const { apiAccess, apiUser } = require("../../../utils/middleware/apiAccess");

function apiToolCallLogEndpoints(app) {
  if (!app) return;

  app.get(
    "/v1/tool-call-logs",
    apiAccess.ownRecords,
    async (request, response) => {
      /*
      #swagger.tags = ['Tool Call Logs']
      #swagger.description = 'Audit records of MCP tool calls, newest first, 50 per page. The API key of a regular user only returns the records of that user, and the userId and scope parameters cannot widen that. The API key of an administrator returns the records of every user with usernames, can filter by user, and can pass scope=mine to see only its own records. Arguments and result previews are stored redacted.'
      #swagger.parameters['page'] = {
          in: 'query',
          description: 'Page number, starting at 1.',
          required: false,
          type: 'integer'
      }
      #swagger.parameters['status'] = {
          in: 'query',
          description: 'Only records with this status, one of the values listed in the statuses field of the response. Unknown values are ignored.',
          required: false,
          type: 'string'
      }
      #swagger.parameters['userId'] = {
          in: 'query',
          description: 'Administrators only. Only records of this user. Ignored for other callers.',
          required: false,
          type: 'integer'
      }
      #swagger.parameters['scope'] = {
          in: 'query',
          description: 'Administrators only. Pass mine to limit the result to the records of the caller.',
          required: false,
          type: 'string'
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                logs: [
                  {
                    id: 12,
                    userId: 2,
                    workspaceId: 1,
                    channel: "api",
                    serverName: "tickets",
                    toolName: "ticket_comment",
                    status: "approval_required",
                    approved: false,
                    arguments: "{\"ticketId\":\"TKT-RD-1042\",\"comment\":\"...\"}",
                    resultPreview: null,
                    error: null,
                    durationMs: null,
                    apiKeyPrefix: "a1b2c3d4",
                    createdAt: "2026-11-27T08:36:48.230Z"
                  }
                ],
                total: 1,
                page: 1,
                pageSize: 50,
                scope: "mine",
                statuses: ["succeeded", "failed", "denied", "credential_missing", "approval_required", "approval_rejected", "approval_timeout", "timeout"]
              }
            }
          }
        }
      }
      #swagger.responses[401] = {
        description: "The API key is not tied to an active user."
      }
      #swagger.responses[403] = {
        schema: {
          "$ref": "#/definitions/InvalidAPIKey"
        }
      }
      */
      try {
        const result = await ToolCallLog.listVisibleTo({
          user: apiUser(response),
          multiUser: !!response.locals.multiUserMode,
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

module.exports = { apiToolCallLogEndpoints };
