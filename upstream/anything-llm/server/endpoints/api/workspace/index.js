const { v4: uuidv4 } = require("uuid");
const {
  checkModelSettingsUpdate,
  pickModelOrReject,
} = require("../../../utils/helpers/modelSelection");
const { checkMcpSettingsUpdate } = require("../../../utils/MCP/access");
const { Document } = require("../../../models/documents");
const { Telemetry } = require("../../../models/telemetry");
const { DocumentVectors } = require("../../../models/vectors");
const { Workspace } = require("../../../models/workspace");
const { WorkspaceChats } = require("../../../models/workspaceChats");
const {
  getVectorDbClass,
  resolveProviderConnector,
} = require("../../../utils/helpers");
const { multiUserMode, reqBody, toBoundedInt } = require("../../../utils/http");
const {
  apiAccess,
  apiUser,
  isAdmin,
  memberWorkspaceWhere,
  visibleThreadsWhere,
} = require("../../../utils/middleware/apiAccess");
const { VALID_CHAT_MODE } = require("../../../utils/chats/stream");
const { EventLogs } = require("../../../models/eventLogs");
const {
  convertToChatHistory,
  writeResponseChunk,
} = require("../../../utils/helpers/chat/responses");
const { ApiChatHandler } = require("../../../utils/chats/apiChatHandler");
const {
  enqueueEmbeds,
  enqueueReplacement,
} = require("../../../utils/DocumentIndexWorker");
const { handleAPIFileUpload } = require("../../../utils/files/multer");
const { DocumentIndexJob } = require("../../../models/documentIndexJob");
const {
  DOCUMENT_NOT_FOUND,
  canAccessDocument,
  documentContent,
  documentOriginal,
  sendOriginal,
} = require("../../../utils/documentAccess");
const { getModelTag } = require("../../utils");
const {
  workspaceDeletionProtection,
} = require("../../../utils/middleware/workspaceDeletionProtection");

function apiWorkspaceEndpoints(app) {
  if (!app) return;

  app.post("/v1/workspace/new", apiAccess.admin, async (request, response) => {
    /*
    #swagger.tags = ['Workspaces']
    #swagger.description = 'Create a new workspace'
    #swagger.requestBody = {
      description: 'JSON object containing workspace configuration.',
      required: true,
      content: {
        "application/json": {
          example: {
            name: "My New Workspace",
            similarityThreshold: 0.7,
            openAiTemp: 0.7,
            openAiHistory: 20,
            openAiPrompt: "Custom prompt for responses",
            queryRefusalResponse: "Custom refusal message",
            chatMode: "chat",
            topN: 4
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
              workspace: {
                "id": 79,
                "name": "Sample workspace",
                "slug": "sample-workspace",
                "createdAt": "2023-08-17 00:45:03",
                "openAiTemp": null,
                "lastUpdatedAt": "2023-08-17 00:45:03",
                "openAiHistory": 20,
                "openAiPrompt": null
              },
              message: 'Workspace created'
            }
          }
        }
      }
    }
    #swagger.responses[403] = {
      schema: {
        "$ref": "#/definitions/InvalidAPIKey"
      }
    }
    */
    try {
      const { name = null, ...additionalFields } = reqBody(request);
      const { workspace, message } = await Workspace.new(
        name,
        apiUser(response)?.id ?? null,
        additionalFields
      );

      if (!workspace) {
        response.status(400).json({ workspace: null, message });
        return;
      }

      await Telemetry.sendTelemetry("workspace_created", {
        multiUserMode: multiUserMode(response),
        LLMSelection: process.env.LLM_PROVIDER || "openai",
        Embedder: process.env.EMBEDDING_ENGINE || "inherit",
        VectorDbSelection: process.env.VECTOR_DB || "lancedb",
        TTSSelection: process.env.TTS_PROVIDER || "native",
        LLMModel: getModelTag(),
      });
      await EventLogs.logEvent("api_workspace_created", {
        workspaceName: workspace?.name || "Unknown Workspace",
      });
      response.status(200).json({ workspace, message });
    } catch (e) {
      console.error(e.message, e);
      response.sendStatus(500).end();
    }
  });

  app.get("/v1/workspaces", apiAccess.member, async (request, response) => {
    /*
    #swagger.tags = ['Workspaces']
    #swagger.description = 'List all current workspaces'
    #swagger.responses[200] = {
      content: {
        "application/json": {
          schema: {
            type: 'object',
            example: {
              workspaces: [
                {
                  "id": 79,
                  "name": "Sample workspace",
                  "slug": "sample-workspace",
                  "createdAt": "2023-08-17 00:45:03",
                  "openAiTemp": null,
                  "lastUpdatedAt": "2023-08-17 00:45:03",
                  "openAiHistory": 20,
                  "openAiPrompt": null,
                  "threads": []
                }
              ],
            }
          }
        }
      }
    }
    #swagger.responses[403] = {
      schema: {
        "$ref": "#/definitions/InvalidAPIKey"
      }
    }
    */
    try {
      const workspaces = await Workspace._findMany({
        where: memberWorkspaceWhere(response),
        include: {
          threads: {
            where: visibleThreadsWhere(response),
            select: {
              user_id: true,
              slug: true,
              name: true,
            },
          },
        },
      });
      response.status(200).json({ workspaces });
    } catch (e) {
      console.error(e.message, e);
      response.sendStatus(500).end();
    }
  });

  app.get(
    "/v1/workspace/:slug",
    apiAccess.workspace,
    async (request, response) => {
      /*
    #swagger.tags = ['Workspaces']
    #swagger.description = 'Get a workspace by its unique slug.'
    #swagger.parameters['slug'] = {
        in: 'path',
        description: 'Unique slug of workspace to find',
        required: true,
        type: 'string'
    }
    #swagger.responses[200] = {
      content: {
        "application/json": {
          schema: {
            type: 'object',
            example: {
              workspace: [
                {
                  "id": 79,
                  "name": "My workspace",
                  "slug": "my-workspace-123",
                  "createdAt": "2023-08-17 00:45:03",
                  "openAiTemp": null,
                  "lastUpdatedAt": "2023-08-17 00:45:03",
                  "openAiHistory": 20,
                  "openAiPrompt": null,
                  "documents": [],
                  "threads": []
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
        const workspace = await Workspace._findMany({
          where: {
            id: response.locals.workspace.id,
          },
          include: {
            documents: true,
            threads: {
              where: visibleThreadsWhere(response),
              select: {
                user_id: true,
                slug: true,
              },
            },
          },
        });

        response.status(200).json({ workspace });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.delete(
    "/v1/workspace/:slug",
    [apiAccess.admin, workspaceDeletionProtection],
    async (request, response) => {
      /*
    #swagger.tags = ['Workspaces']
    #swagger.description = 'Deletes a workspace by its slug.'
    #swagger.parameters['slug'] = {
        in: 'path',
        description: 'Unique slug of workspace to delete',
        required: true,
        type: 'string'
    }
    #swagger.responses[403] = {
      schema: {
        "$ref": "#/definitions/InvalidAPIKey"
      }
    }
    */
      try {
        const { slug = "" } = request.params;
        const VectorDb = getVectorDbClass();
        const workspace = await Workspace.get({ slug: String(slug) });

        if (!workspace) {
          response.sendStatus(400).end();
          return;
        }

        const workspaceId = Number(workspace.id);
        await WorkspaceChats.delete({ workspaceId: workspaceId });
        await DocumentVectors.deleteForWorkspace(workspaceId);
        await Document.delete({ workspaceId: workspaceId });
        await Workspace.delete({ id: workspaceId });

        await EventLogs.logEvent("api_workspace_deleted", {
          workspaceName: workspace?.name || "Unknown Workspace",
        });
        try {
          await VectorDb["delete-namespace"]({ namespace: slug });
        } catch (e) {
          console.error(e.message);
        }
        response.sendStatus(200).end();
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.post(
    "/v1/workspace/:slug/update",
    apiAccess.admin,
    async (request, response) => {
      /*
    #swagger.tags = ['Workspaces']
    #swagger.description = 'Update workspace settings by its unique slug.'
    #swagger.parameters['slug'] = {
        in: 'path',
        description: 'Unique slug of workspace to find',
        required: true,
        type: 'string'
    }
    #swagger.requestBody = {
      description: 'JSON object containing new settings to update a workspace. All keys are optional and will not update unless provided',
      required: true,
      content: {
        "application/json": {
          example: {
            "name": 'Updated Workspace Name',
            "openAiTemp": 0.2,
            "openAiHistory": 20,
            "openAiPrompt": "Respond to all inquires and questions in binary - do not respond in any other format."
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
              workspace: {
                "id": 79,
                "name": "My workspace",
                "slug": "my-workspace-123",
                "createdAt": "2023-08-17 00:45:03",
                "openAiTemp": null,
                "lastUpdatedAt": "2023-08-17 00:45:03",
                "openAiHistory": 20,
                "openAiPrompt": null,
                "documents": []
              },
              message: null,
            }
          }
        }
      }
    }
    #swagger.responses[403] = {
      schema: {
        "$ref": "#/definitions/InvalidAPIKey"
      }
    }
    */
      try {
        const { slug = null } = request.params;
        const data = reqBody(request);
        const currWorkspace = await Workspace.get({ slug: String(slug) });

        if (!currWorkspace) {
          response.sendStatus(400).end();
          return;
        }

        const isAdmin = true;
        const rejected =
          checkModelSettingsUpdate(currWorkspace, data, { isAdmin }) ??
          checkMcpSettingsUpdate(currWorkspace, data, { isAdmin });
        if (rejected)
          return response.status(rejected.status).json({
            workspace: null,
            message: rejected.error,
            code: rejected.code,
            params: rejected.params ?? null,
          });

        const { workspace, message } = await Workspace.update(
          currWorkspace.id,
          data
        );

        if (!workspace)
          return response.status(500).json({ workspace: null, message });
        return response.status(200).json({ workspace, message });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.get(
    "/v1/workspace/:slug/chats",
    apiAccess.workspace,
    async (request, response) => {
      /*
    #swagger.tags = ['Workspaces']
    #swagger.description = 'Get a workspaces chats regardless of user by its unique slug.'
    #swagger.parameters['slug'] = {
        in: 'path',
        description: 'Unique slug of workspace to find',
        required: true,
        type: 'string'
    }
    #swagger.parameters['apiSessionId'] = {
        in: 'query',
        description: 'Optional apiSessionId to filter by',
        required: false,
        type: 'string'
    }
    #swagger.parameters['limit'] = {
        in: 'query',
        description: 'Optional number of chat messages to return (default: 100)',
        required: false,
        type: 'integer'
    }
    #swagger.parameters['orderBy'] = {
        in: 'query',
        description: 'Optional order of chat messages (asc or desc)',
        required: false,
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
        const {
          apiSessionId = null,
          limit = 100,
          orderBy = "asc",
        } = request.query;
        const workspace = response.locals.workspace;
        const user = apiUser(response);

        const validLimit = toBoundedInt(limit, 100, { min: 1 });
        const validOrderBy = ["asc", "desc"].includes(orderBy)
          ? orderBy
          : "asc";

        let history;
        if (apiSessionId) {
          history = await WorkspaceChats.forWorkspaceByApiSessionId(
            workspace.id,
            apiSessionId,
            validLimit,
            { createdAt: validOrderBy },
            user?.id ?? null
          );
        } else if (user && !isAdmin(user)) {
          // Members only see their own conversation, never their colleagues'.
          history = await WorkspaceChats.forWorkspaceByUser(
            workspace.id,
            user.id,
            validLimit,
            { createdAt: validOrderBy }
          );
        } else {
          history = await WorkspaceChats.forWorkspace(
            workspace.id,
            validLimit,
            {
              createdAt: validOrderBy,
            }
          );
        }
        response.status(200).json({ history: convertToChatHistory(history) });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.post(
    "/v1/workspace/:slug/update-embeddings",
    apiAccess.admin,
    async (request, response) => {
      /*
    #swagger.tags = ['Workspaces']
    #swagger.description = 'Add or remove documents from a workspace by its unique slug. Removals are applied immediately; added documents are embedded asynchronously by background index jobs, so the returned workspace may not list them yet. Follow the returned jobs with GET /v1/workspace/:slug/index-jobs.'
    #swagger.parameters['slug'] = {
        in: 'path',
        description: 'Unique slug of workspace to find',
        required: true,
        type: 'string'
    }
    #swagger.requestBody = {
      description: 'JSON object of additions and removals of documents to add to update a workspace. The value should be the folder + filename with the exclusions of the top-level documents path.',
      required: true,
      content: {
        "application/json": {
          example: {
            adds: ["custom-documents/my-pdf.pdf-hash.json"],
            deletes: ["custom-documents/anythingllm.txt-hash.json"]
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
              workspace: {
                "id": 79,
                "name": "My workspace",
                "slug": "my-workspace-123",
                "createdAt": "2023-08-17 00:45:03",
                "openAiTemp": null,
                "lastUpdatedAt": "2023-08-17 00:45:03",
                "openAiHistory": 20,
                "openAiPrompt": null,
                "documents": []
              },
              jobs: [
                {
                  "id": 12,
                  "workspaceId": 79,
                  "docpath": "custom-documents/my-pdf.pdf-hash.json",
                  "operation": "embed",
                  "status": "queued",
                  "attempts": 0,
                  "maxAttempts": 3,
                  "hasError": false
                }
              ],
              message: null,
            }
          }
        }
      }
    }
    #swagger.responses[403] = {
      schema: {
        "$ref": "#/definitions/InvalidAPIKey"
      }
    }
    */
      try {
        const { slug = null } = request.params;
        const { adds = [], deletes = [] } = reqBody(request);
        const currWorkspace = await Workspace.get({ slug: String(slug) });

        if (!currWorkspace) {
          response.sendStatus(400).end();
          return;
        }

        const userId = apiUser(response)?.id ?? null;
        await Document.removeDocuments(currWorkspace, deletes, userId);
        // Additions are embedded by the background index worker.
        const jobs = await enqueueEmbeds(currWorkspace, adds, userId);
        const updatedWorkspace = await Workspace.get({
          id: Number(currWorkspace.id),
        });
        response.status(200).json({ workspace: updatedWorkspace, jobs });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.post(
    "/v1/workspace/:slug/update-pin",
    apiAccess.admin,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'Add or remove pin from a document in a workspace by its unique slug.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace to find',
          required: true,
          type: 'string'
      }
      #swagger.requestBody = {
        description: 'JSON object with the document path and pin status to update.',
        required: true,
        content: {
          "application/json": {
            example: {
              docPath: "custom-documents/my-pdf.pdf-hash.json",
              pinStatus: true
            }
          }
        }
      }
      #swagger.responses[200] = {
        description: 'OK',
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                message: 'Pin status updated successfully'
              }
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: 'Workspace or document not found'
      }
      #swagger.responses[500] = {
        description: 'Internal Server Error'
      }
      */
      try {
        const { slug = null } = request.params;
        const { docPath, pinStatus = false } = reqBody(request);
        const workspace = await Workspace.get({ slug: String(slug) });
        if (!workspace) return response.sendStatus(404).end();

        const document = await Document.get({
          workspaceId: workspace.id,
          docpath: docPath,
        });
        if (!document) return response.sendStatus(404).end();

        await Document.update(document.id, { pinned: pinStatus });
        return response
          .status(200)
          .json({ message: "Pin status updated successfully" })
          .end();
      } catch (error) {
        console.error("Error processing the pin status update:", error);
        return response.status(500).end();
      }
    }
  );

  app.post(
    "/v1/workspace/:slug/chat",
    apiAccess.workspace,
    async (request, response) => {
      /*
   #swagger.tags = ['Workspaces']
   #swagger.description = 'Execute a chat with a workspace'
   #swagger.requestBody = {
       description: 'Send a prompt to the workspace and the type of conversation (automatic, query or chat).<br/><b>Query:</b> Will not use LLM unless there are relevant sources from vectorDB & does not recall chat history.<br/><b>Automatic:</b> Will use tool-calling if the provider supports native tool calling without needing to invoke @agent.<br/><b>Chat:</b> Uses LLM general knowledge w/custom embeddings to produce output, uses rolling chat history.<br/><b>Attachments:</b> Can include images and documents.<br/><b>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Document attachments:</b> must have the mime type <code>application/anythingllm-document</code> - otherwise it will be passed to the LLM as an image and may fail to process. This uses the built-in document processor to first parse the document to text before injecting it into the context window.<br/><b>Model:</b> optional <code>{provider, model}</code> from the workspace allowed models; when omitted the workspace default model answers. A model that is not allowed is refused with 403 and the list of allowed models (<code>allowedModels</code>); a malformed one with 400.',
       required: true,
       content: {
         "application/json": {
           example: {
             message: "What is AnythingLLM?",
             mode:"automatic | query | chat",
             sessionId: "identifier-to-partition-chats-by-external-id",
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
       "application/json": {
         schema: {
           type: 'object',
           example: {
              id: 'chat-uuid',
              type: "abort | textResponse",
              textResponse: "Response to your query",
              sources: [{title: "anythingllm.txt", chunk: "This is a context chunk used in the answer of the prompt by the LLM,"}],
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
          sessionId = null,
          attachments = [],
          reset = false,
          model = null,
        } = reqBody(request);
        const workspace = response.locals.workspace;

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

        const picked = pickModelOrReject(response, workspace, model);
        if (!picked) return;
        const result = await ApiChatHandler.chatSync({
          workspace,
          message,
          mode: resolvedMode,
          user: apiUser(response),
          thread: null,
          sessionId: !!sessionId ? String(sessionId) : null,
          attachments,
          reset,
          modelChoice: picked.choice,
          apiKeyPrefix: response.locals.apiKey?.secretPrefix ?? null,
        });

        await Telemetry.sendTelemetry("sent_chat", {
          LLMSelection:
            workspace.chatProvider ?? process.env.LLM_PROVIDER ?? "openai",
          Embedder: process.env.EMBEDDING_ENGINE || "inherit",
          VectorDbSelection: process.env.VECTOR_DB || "lancedb",
          TTSSelection: process.env.TTS_PROVIDER || "native",
        });
        await EventLogs.logEvent("api_sent_chat", {
          workspaceName: workspace?.name,
          chatModel: workspace?.chatModel || "System Default",
        });
        return response.status(200).json({ ...result });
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
    "/v1/workspace/:slug/stream-chat",
    apiAccess.workspace,
    async (request, response) => {
      /*
   #swagger.tags = ['Workspaces']
   #swagger.description = 'Execute a streamable chat with a workspace'
   #swagger.requestBody = {
       description: 'Send a prompt to the workspace and the type of conversation (automatic, query or chat).<br/><b>Query:</b> Will not use LLM unless there are relevant sources from vectorDB & does not recall chat history.<br/><b>Automatic:</b> Will use tool-calling if the provider supports native tool calling without needing to invoke @agent.<br/><b>Chat:</b> Uses LLM general knowledge w/custom embeddings to produce output, uses rolling chat history.<br/><b>Attachments:</b> Can include images and documents.<br/><b>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Document attachments:</b> must have the mime type <code>application/anythingllm-document</code> - otherwise it will be passed to the LLM as an image and may fail to process. This uses the built-in document processor to first parse the document to text before injecting it into the context window.<br/><b>Model:</b> optional <code>{provider, model}</code> from the workspace allowed models; when omitted the workspace default model answers. A model that is not allowed is refused with 403 and the list of allowed models (<code>allowedModels</code>); a malformed one with 400.',
       required: true,
       content: {
         "application/json": {
           example: {
             message: "What is AnythingLLM?",
             mode: "automatic | query | chat",
             sessionId: "identifier-to-partition-chats-by-external-id",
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
      try {
        const {
          message,
          mode = null,
          sessionId = null,
          attachments = [],
          reset = false,
          model = null,
        } = reqBody(request);
        const workspace = response.locals.workspace;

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

        const picked = pickModelOrReject(response, workspace, model);
        if (!picked) return;
        response.setHeader("Cache-Control", "no-cache");
        response.setHeader("Content-Type", "text/event-stream");
        response.setHeader("Access-Control-Allow-Origin", "*");
        response.setHeader("Connection", "keep-alive");
        response.flushHeaders();

        await ApiChatHandler.streamChat({
          response,
          workspace,
          message,
          mode: resolvedMode,
          user: apiUser(response),
          thread: null,
          sessionId: !!sessionId ? String(sessionId) : null,
          attachments,
          reset,
          modelChoice: picked.choice,
          apiKeyPrefix: response.locals.apiKey?.secretPrefix ?? null,
        });
        await Telemetry.sendTelemetry("sent_chat", {
          LLMSelection:
            workspace.chatProvider ?? process.env.LLM_PROVIDER ?? "openai",
          Embedder: process.env.EMBEDDING_ENGINE || "inherit",
          VectorDbSelection: process.env.VECTOR_DB || "lancedb",
          TTSSelection: process.env.TTS_PROVIDER || "native",
        });
        await EventLogs.logEvent("api_sent_chat", {
          workspaceName: workspace?.name,
          chatModel: workspace?.chatModel || "System Default",
        });
        response.end();
      } catch (e) {
        console.error(e.message, e);
        writeResponseChunk(response, {
          id: uuidv4(),
          type: "abort",
          textResponse: null,
          sources: [],
          close: true,
          error: e.message,
        });
        response.end();
      }
    }
  );

  app.post(
    "/v1/workspace/:slug/replace-document",
    [apiAccess.admin, handleAPIFileUpload],
    async (request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'Upload a new version of a document that is active in the workspace. The current version keeps answering until the new version is fully embedded in the background; they are then swapped atomically and the old vectors purged. Follow the returned job through the index-jobs endpoint.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.requestBody = {
        description: 'The new version as file upload, and the docpath of the version it replaces.',
        required: true,
        content: {
          "multipart/form-data": {
            schema: {
              type: 'object',
              required: ['file', 'replaces'],
              properties: {
                file: { type: 'string', format: 'binary' },
                replaces: { type: 'string', example: 'custom-documents/spec.txt-uuid.json' }
              }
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
                success: true,
                error: null,
                job: { id: 14, operation: "replace", status: "queued" },
                document: { id: "uuid", location: "custom-documents/spec-v2.txt-uuid.json" }
              }
            }
          }
        }
      }
      #swagger.responses[403] = {
        schema: {
          "$ref": "#/definitions/InvalidAPIKey"
        }
      }
      */
      try {
        const workspace = await Workspace.get({
          slug: String(request.params.slug),
        });
        if (!workspace)
          return response
            .status(404)
            .json({ success: false, error: "Workspace not found." });

        const { replaces = null } = reqBody(request);
        const result = await enqueueReplacement(workspace, {
          replaces,
          file: request.file,
          userId: apiUser(response)?.id ?? null,
        });
        if (result.status !== 200)
          return response.status(result.status).json({
            success: false,
            error: result.error,
            job: result.job ?? null,
          });
        response.status(200).json({
          success: true,
          error: null,
          job: result.job,
          document: result.document,
        });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.get(
    "/v1/workspace/:slug/index-jobs",
    apiAccess.workspace,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'Indexing jobs of a workspace (newest first): documents being embedded in the background, their status and attempts. Error details are only included for administrators.'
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
                jobs: [
                  {
                    id: 12,
                    workspaceId: 1,
                    docpath: "custom-documents/handbook.pdf-uuid.json",
                    operation: "embed",
                    targetDocId: "uuid",
                    status: "succeeded",
                    attempts: 1,
                    maxAttempts: 3,
                    hasError: false
                  }
                ],
                error: null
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
        const jobs = await DocumentIndexJob.forWorkspace(
          response.locals.workspace.id,
          { includeErrors: !apiUser(response) || isAdmin(apiUser(response)) }
        );
        response.status(200).json({ jobs, error: null });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.get(
    "/v1/workspace/:slug/documents/:docId/content",
    apiAccess.workspace,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'The part of an active workspace document a citation points to. Paged documents (PDF) return the page(s) the cited chunk spans; other documents a window of text around it. Pass the chunkStart and chunkEnd of a citation to get the highlight offsets (relative to window.text). A document that is missing, removed or not in this workspace answers 404.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.parameters['docId'] = {
          in: 'path',
          description: 'docId of the cited document (from the citation)',
          required: true,
          type: 'string'
      }
      #swagger.parameters['chunkStart'] = {
          in: 'query',
          description: 'chunkStart of the citation',
          required: false,
          type: 'integer'
      }
      #swagger.parameters['chunkEnd'] = {
          in: 'query',
          description: 'chunkEnd of the citation',
          required: false,
          type: 'integer'
      }
      #swagger.parameters['page'] = {
          in: 'query',
          description: 'Page to show when no chunk is given (paged documents)',
          required: false,
          type: 'integer'
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                document: {
                  docId: "uuid",
                  title: "handbook.pdf",
                  original: { type: "pdf" }
                },
                window: {
                  text: "Text of page 2 ...",
                  start: 1180,
                  end: 2310,
                  length: 3480,
                  pages: { from: 2, to: 2 },
                  highlight: { start: 120, end: 980 }
                }
              }
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: "The document does not exist, is not active in the workspace, or the API key's user cannot access the workspace.",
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
        const access = await canAccessDocument({
          user: apiUser(response),
          multiUser: multiUserMode(response),
          slug: request.params.slug,
          docId: request.params.docId,
        });
        const content =
          access && (await documentContent(access.document, request.query));
        if (!content) return response.status(404).json(DOCUMENT_NOT_FOUND);
        response.status(200).json(content);
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.get(
    "/v1/workspace/:slug/documents/:docId/original",
    apiAccess.workspace,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'Download the original uploaded file of an active workspace document. Always sent as an attachment with X-Content-Type-Options: nosniff. A document that is missing, removed, not in this workspace or without a kept original answers 404.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.parameters['docId'] = {
          in: 'path',
          description: 'docId of the cited document (from the citation)',
          required: true,
          type: 'string'
      }
      #swagger.responses[200] = {
        description: 'The original file (Content-Disposition: attachment).'
      }
      #swagger.responses[404] = {
        description: "The document or its original does not exist, the document is not active in the workspace, or the API key's user cannot access the workspace.",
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
        const access = await canAccessDocument({
          user: apiUser(response),
          multiUser: multiUserMode(response),
          slug: request.params.slug,
          docId: request.params.docId,
        });
        const original = access && (await documentOriginal(access.document));
        if (!original) return response.status(404).json(DOCUMENT_NOT_FOUND);
        sendOriginal(response, original);
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.post(
    "/v1/workspace/:slug/vector-search",
    apiAccess.workspace,
    async (request, response) => {
      /*
    #swagger.tags = ['Workspaces']
    #swagger.description = 'Perform a vector similarity search in a workspace'
    #swagger.parameters['slug'] = {
        in: 'path',
        description: 'Unique slug of workspace to search in',
        required: true,
        type: 'string'
    }
    #swagger.requestBody = {
      description: 'Query to perform vector search with and optional parameters',
      required: true,
      content: {
        "application/json": {
          example: {
            query: "What is the meaning of life?",
            topN: 4,
            scoreThreshold: 0.75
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
              results: [
                {
                  id: "5a6bee0a-306c-47fc-942b-8ab9bf3899c4",
                  text: "Document chunk content...",
                  metadata: {
                    url: "file://document.txt",
                    title: "document.txt",
                    author: "no author specified",
                    description: "no description found",
                    docSource: "post:123456",
                    chunkSource: "document.txt",
                    published: "12/1/2024, 11:39:39 AM",
                    wordCount: 8,
                    tokenCount: 9
                  },
                  distance: 0.541887640953064,
                  score: 0.45811235904693604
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
    */
      try {
        const { query, topN, scoreThreshold } = reqBody(request);
        const workspace = response.locals.workspace;

        if (!query?.length)
          return response.status(400).json({
            message: "Query parameter cannot be empty.",
          });

        const VectorDb = getVectorDbClass();
        const hasVectorizedSpace = await VectorDb.hasNamespace(workspace.slug);
        const embeddingsCount = await VectorDb.namespaceCount(workspace.slug);

        if (!hasVectorizedSpace || embeddingsCount === 0)
          return response.status(200).json({
            results: [],
            message: "No embeddings found for this workspace.",
          });

        const parseSimilarityThreshold = () => {
          let input = parseFloat(scoreThreshold);
          if (isNaN(input) || input < 0 || input > 1)
            return workspace?.similarityThreshold ?? 0.25;
          return input;
        };

        const parseTopN = () => {
          let input = Number(topN);
          if (isNaN(input) || input < 1) return workspace?.topN ?? 4;
          return input;
        };

        const { connector: LLMConnector } = await resolveProviderConnector({
          workspace,
          prompt: String(query),
        });

        const results = await VectorDb.performSimilaritySearch({
          namespace: workspace.slug,
          input: String(query),
          LLMConnector,
          similarityThreshold: parseSimilarityThreshold(),
          topN: parseTopN(),
          rerank: workspace?.vectorSearchMode === "rerank",
        });

        response.status(200).json({
          results: results.sources.map((source) => ({
            id: source.id,
            text: source.text,
            metadata: {
              url: source.url,
              title: source.title,
              author: source.docAuthor,
              description: source.description,
              docSource: source.docSource,
              chunkSource: source.chunkSource,
              published: source.published,
              wordCount: source.wordCount,
              tokenCount: source.token_count_estimate,
            },
            distance: source._distance,
            score: source.score,
          })),
        });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );
}

module.exports = { apiWorkspaceEndpoints };
