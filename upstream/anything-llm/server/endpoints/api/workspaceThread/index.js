const { v4: uuidv4 } = require("uuid");
const {
  pickModelOrReject,
  chatEventModel,
} = require("../../../utils/helpers/modelSelection");
const { WorkspaceThread } = require("../../../models/workspaceThread");
const {
  apiAccess,
  actingApiUser,
} = require("../../../utils/middleware/apiAccess");
const { reqBody, multiUserMode } = require("../../../utils/http");
const { VALID_CHAT_MODE } = require("../../../utils/chats/stream");
const { Telemetry } = require("../../../models/telemetry");
const { logApiEvent } = require("../../../utils/security/auditActor");
const {
  writeResponseChunk,
  convertToChatHistory,
} = require("../../../utils/helpers/chat/responses");
const { WorkspaceChats } = require("../../../models/workspaceChats");
const { ApiChatHandler } = require("../../../utils/chats/apiChatHandler");
const { getModelTag } = require("../../utils");

function apiWorkspaceThreadEndpoints(app) {
  if (!app) return;

  app.post(
    "/v1/workspace/:slug/thread/new",
    apiAccess.workspace,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspace Threads']
      #swagger.description = 'Create a new workspace thread'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.requestBody = {
        description: 'Optional userId associated with the thread, thread slug and thread name',
        required: false,
        content: {
          "application/json": {
            example: {
              userId: 1,
              name: 'Name',
              slug: 'thread-slug'
            }
          }
        }
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                thread: {
                  "id": 1,
                  "name": "Thread",
                  "slug": "thread-uuid",
                  "user_id": 1,
                  "workspace_id": 1
                },
                message: null
              }
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: "The workspace or thread does not exist, or the API key's user cannot access it.",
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
        const { userId = null, name = null, slug = null } = reqBody(request);
        const workspace = response.locals.workspace;

        // 多用户模式下，线程归属于 API key 的用户。只有管理员可以代表其他用户创建线程。
        // 单用户模式下没有用户，因此线程没有所有者。
        const owner = await actingApiUser(response, userId);
        if (response.locals.multiUserMode && !owner) {
          response
            .status(400)
            .json({ thread: null, message: "User not found." });
          return;
        }

        const { thread, message, conflict } = await WorkspaceThread.new(
          workspace,
          owner?.id ?? null,
          { name, slug }
        );
        if (!thread)
          return response
            .status(conflict ? 409 : 500)
            .json({ thread: null, message });

        await Telemetry.sendTelemetry("workspace_thread_created", {
          multiUserMode: multiUserMode(response),
          LLMSelection: process.env.LLM_PROVIDER || "openai",
          Embedder: process.env.EMBEDDING_ENGINE || "inherit",
          VectorDbSelection: process.env.VECTOR_DB || "lancedb",
          TTSSelection: process.env.TTS_PROVIDER || "native",
        });
        await logApiEvent(
          "api_workspace_thread_created",
          {
            workspaceName: workspace?.name || "Unknown Workspace",
          },
          response
        );
        response.status(200).json({ thread, message });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.post(
    "/v1/workspace/:slug/thread/:threadSlug/update",
    apiAccess.ownThread,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspace Threads']
      #swagger.description = 'Update thread name by its unique slug.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.parameters['threadSlug'] = {
          in: 'path',
          description: 'Unique slug of thread',
          required: true,
          type: 'string'
      }
      #swagger.requestBody = {
        description: 'JSON object containing new name to update the thread.',
        required: true,
        content: {
          "application/json": {
            example: {
              "name": 'Updated Thread Name'
            }
          }
        }
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                thread: {
                  "id": 1,
                  "name": "Updated Thread Name",
                  "slug": "thread-uuid",
                  "user_id": 1,
                  "workspace_id": 1
                },
                message: null,
              }
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: "The workspace or thread does not exist, or the API key's user cannot access it.",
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
        const { name } = reqBody(request);
        const thread = response.locals.thread;

        const { thread: updatedThread, message } = await WorkspaceThread.update(
          thread,
          { name }
        );
        response.status(200).json({ thread: updatedThread, message });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.delete(
    "/v1/workspace/:slug/thread/:threadSlug",
    apiAccess.ownThread,
    async (request, response) => {
      /*
    #swagger.tags = ['Workspace Threads']
    #swagger.description = 'Delete a workspace thread'
    #swagger.parameters['slug'] = {
        in: 'path',
        description: 'Unique slug of workspace',
        required: true,
        type: 'string'
    }
    #swagger.parameters['threadSlug'] = {
        in: 'path',
        description: 'Unique slug of thread',
        required: true,
        type: 'string'
    }
    #swagger.responses[200] = {
      description: 'Thread deleted successfully'
    }
    #swagger.responses[404] = {
      description: "The workspace or thread does not exist, or the API key's user cannot access it.",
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
        const { workspace, thread } = response.locals;
        await WorkspaceThread.delete({
          id: thread.id,
          workspace_id: workspace.id,
        });
        response.sendStatus(200).end();
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.get(
    "/v1/workspace/:slug/thread/:threadSlug/chats",
    apiAccess.ownThread,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspace Threads']
      #swagger.description = 'Get chats for a workspace thread'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.parameters['threadSlug'] = {
          in: 'path',
          description: 'Unique slug of thread',
          required: true,
          type: 'string'
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                history: [
                  {
                    "role": "user",
                    "content": "What is AnythingLLM?",
                    "sentAt": 1692851630
                  },
                  {
                    "role": "assistant",
                    "content": "AnythingLLM is a platform that allows you to convert notes, PDFs, and other source materials into a chatbot. It ensures privacy, cites its answers, and allows multiple people to interact with the same documents simultaneously. It is particularly useful for businesses to enhance the visibility and readability of various written communications such as SOPs, contracts, and sales calls. You can try it out with a free trial to see if it meets your business needs.",
                    "sources": [{"source": "object about source document and snippets used"}]
                  }
                ]
              }
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: "The workspace or thread does not exist, or the API key's user cannot access it.",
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
        const { workspace, thread } = response.locals;
        const history = await WorkspaceChats.where(
          {
            workspaceId: workspace.id,
            thread_id: thread.id,
            api_session_id: null, // Do not include API session chats.
            include: true,
          },
          null,
          { id: "asc" }
        );

        response.status(200).json({ history: convertToChatHistory(history) });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.post(
    "/v1/workspace/:slug/thread/:threadSlug/chat",
    apiAccess.ownThread,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspace Threads']
      #swagger.description = 'Chat with a workspace thread'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.parameters['threadSlug'] = {
          in: 'path',
          description: 'Unique slug of thread',
          required: true,
          type: 'string'
      }
      #swagger.requestBody = {
        description: 'Send a prompt to the workspace thread and the type of conversation (query or chat).<br/><b>Model:</b> optional <code>{provider, model}</code> from the workspace allowed models; when omitted the workspace default model answers. A model that is not allowed is refused with 403 and the list of allowed models (<code>allowedModels</code>); a malformed one with 400.',
        required: true,
        content: {
          "application/json": {
            example: {
              message: "What is AnythingLLM?",
              mode: "query | chat",
              userId: 1,
              attachments: [
               {
                 name: "image.png",
                 mime: "image/png",
                 contentString: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA..."
               }
              ],
              reset: false,
              model: { provider: "litellm", model: "my-model" }
            }
          }
        }
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                id: 'chat-uuid',
                type: "abort | textResponse",
                textResponse: "Response to your query",
                sources: [{title: "anythingllm.txt", chunk: "This is a context chunk used in the answer of the prompt by the LLM."}],
                close: true,
                error: "null | text string of the failure mode."
              }
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: "The workspace or thread does not exist, or the API key's user cannot access it.",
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
        const {
          message,
          mode = null,
          userId,
          attachments = [],
          reset = false,
          model = null,
        } = reqBody(request);
        const { workspace, thread } = response.locals;

        const resolvedMode = mode ?? workspace.chatMode;
        if (
          (!message?.length || !VALID_CHAT_MODE.includes(resolvedMode)) &&
          !reset
        ) {
          response.status(400).json({
            id: uuidv4(),
            type: "abort",
            textResponse: null,
            sources: [],
            close: true,
            error: !message?.length
              ? "Message is empty"
              : `${resolvedMode} is not a valid mode.`,
          });
          return;
        }

        // 对话记录归属于 API key 的用户；请求体中的 `userId` 仅对管理员生效。
        const user = await actingApiUser(response, userId);
        const picked = pickModelOrReject(response, workspace, model);
        if (!picked) return;
        const result = await ApiChatHandler.chatSync({
          workspace,
          message,
          mode: resolvedMode,
          user,
          thread,
          attachments,
          reset,
          modelChoice: picked.choice,
          apiKeyPrefix: response.locals.apiKey?.secretPrefix ?? null,
          clientResponse: response,
        });
        await WorkspaceThread.autoRenameThread({
          thread,
          workspace,
          user,
          prompt: message,
        });
        await Telemetry.sendTelemetry("sent_chat", {
          LLMSelection: process.env.LLM_PROVIDER || "openai",
          Embedder: process.env.EMBEDDING_ENGINE || "inherit",
          VectorDbSelection: process.env.VECTOR_DB || "lancedb",
          TTSSelection: process.env.TTS_PROVIDER || "native",
          LLMModel: getModelTag(),
        });
        await logApiEvent(
          "api_sent_chat",
          {
            workspaceName: workspace?.name,
            ...chatEventModel(workspace, picked.choice),
            threadName: thread?.name,
            userId: user?.id,
          },
          response
        );
        response.status(200).json({ ...result });
      } catch (e) {
        console.error(e.message, e);
        response.status(500).json({
          id: uuidv4(),
          type: "abort",
          textResponse: null,
          sources: [],
          close: true,
          error: e.message,
        });
      }
    }
  );

  app.post(
    "/v1/workspace/:slug/thread/:threadSlug/stream-chat",
    apiAccess.ownThread,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspace Threads']
      #swagger.description = 'Stream chat with a workspace thread'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.parameters['threadSlug'] = {
          in: 'path',
          description: 'Unique slug of thread',
          required: true,
          type: 'string'
      }
      #swagger.requestBody = {
        description: 'Send a prompt to the workspace thread and the type of conversation (query or chat).<br/><b>Model:</b> optional <code>{provider, model}</code> from the workspace allowed models; when omitted the workspace default model answers. A model that is not allowed is refused with 403 and the list of allowed models (<code>allowedModels</code>); a malformed one with 400.',
        required: true,
        content: {
          "application/json": {
            example: {
              message: "What is AnythingLLM?",
              mode: "query | chat",
              userId: 1,
              attachments: [
               {
                 name: "image.png",
                 mime: "image/png",
                 contentString: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA..."
               },
               {
                 name: "this is a document.pdf",
                 mime: "application/anythingllm-document",
                 contentString: "data:application/pdf;base64,iVBORw0KGgoAAAANSUhEUgAA..."
               }
              ],
              reset: false,
              model: { provider: "litellm", model: "my-model" }
            }
          }
        }
      }
      #swagger.responses[200] = {
        content: {
          "text/event-stream": {
            schema: {
              type: 'array',
              items: {
                  type: 'string',
              },
              example: [
                {
                  id: 'uuid-123',
                  type: "abort | textResponseChunk",
                  textResponse: "First chunk",
                  sources: [],
                  close: false,
                  error: "null | text string of the failure mode."
                },
                {
                  id: 'uuid-123',
                  type: "abort | textResponseChunk",
                  textResponse: "chunk two",
                  sources: [],
                  close: false,
                  error: "null | text string of the failure mode."
                },
                {
                  id: 'uuid-123',
                  type: "abort | textResponseChunk",
                  textResponse: "final chunk of LLM output!",
                  sources: [{title: "anythingllm.txt", chunk: "This is a context chunk used in the answer of the prompt by the LLM. This will only return in the final chunk."}],
                  close: true,
                  error: "null | text string of the failure mode."
                }
              ]
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: "The workspace or thread does not exist, or the API key's user cannot access it.",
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
      const {
        startSseHeartbeat,
        classifyStreamError,
      } = require("../../../utils/helpers/chat/streamGuards");
      try {
        const {
          message,
          mode = null,
          userId,
          attachments = [],
          reset = false,
          model = null,
        } = reqBody(request);
        const { workspace, thread } = response.locals;

        const resolvedMode = mode ?? workspace.chatMode;
        if (
          (!message?.length || !VALID_CHAT_MODE.includes(resolvedMode)) &&
          !reset
        ) {
          return response.status(400).json({
            id: uuidv4(),
            type: "abort",
            textResponse: null,
            sources: [],
            close: true,
            error: !message?.length
              ? "Message is empty"
              : `${resolvedMode} is not a valid mode.`,
          });
        }

        // 对话记录归属于 API key 的用户；请求体中的 `userId` 仅对管理员生效。
        const user = await actingApiUser(response, userId);

        const picked = pickModelOrReject(response, workspace, model);
        if (!picked) return;
        response.setHeader("Cache-Control", "no-cache");
        response.setHeader("Content-Type", "text/event-stream");
        // 跨域头由全局的跨域策略统一设置（U13，KTD18），流式响应不再单独写通配符
        response.setHeader("Connection", "keep-alive");
        response.flushHeaders();
        const stopHeartbeat = startSseHeartbeat(response);
        try {
          await ApiChatHandler.streamChat({
            response,
            workspace,
            message,
            mode: resolvedMode,
            user,
            thread,
            attachments,
            reset,
            modelChoice: picked.choice,
            apiKeyPrefix: response.locals.apiKey?.secretPrefix ?? null,
          });
          // If thread was renamed emit event to the client via special `action` response.
          await WorkspaceThread.autoRenameThread({
            thread,
            workspace,
            user,
            prompt: message,
            onRename: (thread) => {
              writeResponseChunk(response, {
                action: "rename_thread",
                thread: {
                  slug: thread.slug,
                  name: thread.name,
                },
              });
            },
          });
          await Telemetry.sendTelemetry("sent_chat", {
            LLMSelection: process.env.LLM_PROVIDER || "openai",
            Embedder: process.env.EMBEDDING_ENGINE || "inherit",
            VectorDbSelection: process.env.VECTOR_DB || "lancedb",
            TTSSelection: process.env.TTS_PROVIDER || "native",
            LLMModel: getModelTag(),
          });
          await logApiEvent(
            "api_sent_chat",
            {
              workspaceName: workspace?.name,
              ...chatEventModel(workspace, picked.choice),
              threadName: thread?.name,
              userId: user?.id,
            },
            response
          );
          response.end();
        } finally {
          stopHeartbeat();
        }
      } catch (e) {
        const classified = classifyStreamError(e);
        console.error(e.message, e);
        writeResponseChunk(response, {
          id: uuidv4(),
          type: "abort",
          textResponse: null,
          sources: [],
          close: true,
          error: classified.message,
          errorKind: classified.errorKind,
        });
        response.end();
      }
    }
  );
}

module.exports = { apiWorkspaceThreadEndpoints };
