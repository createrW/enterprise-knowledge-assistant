// 本项目新增的 /v1 模型发现路由，单独成文件以减小上游大文件的改动面。
const { apiAccess } = require("../../../utils/middleware/apiAccess");
const {
  defaultModelOf,
  allowedModelsOf,
  presentModelChoice,
} = require("../../../utils/helpers/modelSelection");

function apiWorkspaceModelEndpoints(app) {
  if (!app) return;

  app.get(
    "/v1/workspace/:slug/models",
    apiAccess.workspace,
    async (_request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'Models that may be chosen for chats in a workspace: its allowlist, or only the default model when no allowlist is set. The model passed to the chat, stream-chat and thread chat endpoints must be one of the listed items, otherwise the request is refused with 403 and the allowed models.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                default: { provider: "generic-openai", model: "ckb-alpha" },
                models: [
                  { provider: "generic-openai", model: "ckb-alpha", label: "Mock A（模拟自部署）", default: true },
                  { provider: "litellm", model: "ckb-beta", label: "Mock B", default: false }
                ]
              }
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: "The workspace does not exist, or the API key's user cannot access it.",
        schema: {
          "$ref": "#/definitions/NotFound"
        }
      }
      #swagger.responses[403] = {
        schema: {
          "$ref": "#/definitions/InvalidAPIKey"
        }
      }
      */
      try {
        const workspace = response.locals.workspace;
        const fallback = defaultModelOf(workspace);
        // 白名单原文与服务商列表只供管理员的白名单编辑器使用，不在 /v1 暴露。
        response.status(200).json({
          default: fallback,
          models: allowedModelsOf(workspace).map((choice) =>
            presentModelChoice(choice, fallback)
          ),
        });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );
}

module.exports = { apiWorkspaceModelEndpoints };
