const { v4: uuidv4 } = require("uuid");
const { reqBody, userFromSession, multiUserMode } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const { Telemetry } = require("../models/telemetry");
const { streamChatWithWorkspace } = require("../utils/chats/stream");
const {
  ROLES,
  flexUserRoleValid,
} = require("../utils/middleware/multiUserProtected");
const { EventLogs } = require("../models/eventLogs");
const {
  validWorkspaceAndThreadSlug,
  validWorkspaceSlug,
} = require("../utils/middleware/validWorkspace");
const { writeResponseChunk } = require("../utils/helpers/chat/responses");
const {
  startSseHeartbeat,
  classifyStreamError,
} = require("../utils/helpers/chat/streamGuards");
const { WorkspaceThread } = require("../models/workspaceThread");
const { User } = require("../models/user");
const { getModelTag } = require("./utils");
const {
  pickModelOrReject,
  chatEventModel,
} = require("../utils/helpers/modelSelection");

function chatEndpoints(app) {
  if (!app) return;

  app.post(
    "/workspace/:slug/stream-chat",
    [validatedRequest, flexUserRoleValid([ROLES.all]), validWorkspaceSlug],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const {
          message,
          attachments = [],
          reasoningEffort = null,
          model = null,
        } = reqBody(request);
        const workspace = response.locals.workspace;

        if (typeof message !== "string" || message.trim().length === 0) {
          response.status(400).json({
            id: uuidv4(),
            type: "abort",
            textResponse: null,
            sources: [],
            close: true,
            error: "Message is empty.",
          });
          return;
        }
        const picked = pickModelOrReject(response, workspace, model);
        if (!picked) return;

        response.setHeader("Cache-Control", "no-cache");
        response.setHeader("Content-Type", "text/event-stream");
        // 跨域头由全局的跨域策略统一设置（U13，KTD18），流式响应不再单独写通配符
        response.setHeader("Connection", "keep-alive");
        response.flushHeaders();
        const stopHeartbeat = startSseHeartbeat(response);
        try {
          if (multiUserMode(response) && !(await User.canSendChat(user))) {
            writeResponseChunk(response, {
              id: uuidv4(),
              type: "abort",
              textResponse: null,
              sources: [],
              close: true,
              error: `You have met your maximum 24 hour chat quota of ${user.dailyMessageLimit} chats. Try again later.`,
            });
            return;
          }

          await streamChatWithWorkspace(
            response,
            workspace,
            message,
            workspace?.chatMode,
            user,
            null,
            attachments,
            typeof reasoningEffort === "string" ? reasoningEffort : null,
            picked.choice
          );
          await Telemetry.sendTelemetry("sent_chat", {
            multiUserMode: multiUserMode(response),
            LLMSelection: process.env.LLM_PROVIDER || "openai",
            Embedder: process.env.EMBEDDING_ENGINE || "inherit",
            VectorDbSelection: process.env.VECTOR_DB || "lancedb",
            multiModal: Array.isArray(attachments) && attachments?.length !== 0,
            TTSSelection: process.env.TTS_PROVIDER || "native",
            LLMModel: getModelTag(),
          });

          await EventLogs.logEvent(
            "sent_chat",
            {
              workspaceName: workspace?.name,
              ...chatEventModel(workspace, picked.choice),
            },
            user?.id
          );
          response.end();
        } finally {
          stopHeartbeat();
        }
      } catch (e) {
        const classified = classifyStreamError(e);
        console.error(e);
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

  app.post(
    "/workspace/:slug/thread/:threadSlug/stream-chat",
    [
      validatedRequest,
      flexUserRoleValid([ROLES.all]),
      validWorkspaceAndThreadSlug,
    ],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const {
          message,
          attachments = [],
          reasoningEffort = null,
          model = null,
        } = reqBody(request);
        const workspace = response.locals.workspace;
        const thread = response.locals.thread;

        if (typeof message !== "string" || message.trim().length === 0) {
          response.status(400).json({
            id: uuidv4(),
            type: "abort",
            textResponse: null,
            sources: [],
            close: true,
            error: "Message is empty.",
          });
          return;
        }
        const picked = pickModelOrReject(response, workspace, model);
        if (!picked) return;

        response.setHeader("Cache-Control", "no-cache");
        response.setHeader("Content-Type", "text/event-stream");
        // 跨域头由全局的跨域策略统一设置（U13，KTD18），流式响应不再单独写通配符
        response.setHeader("Connection", "keep-alive");
        response.flushHeaders();
        const stopHeartbeat = startSseHeartbeat(response);
        try {
          if (multiUserMode(response) && !(await User.canSendChat(user))) {
            writeResponseChunk(response, {
              id: uuidv4(),
              type: "abort",
              textResponse: null,
              sources: [],
              close: true,
              error: `You have met your maximum 24 hour chat quota of ${user.dailyMessageLimit} chats. Try again later.`,
            });
            return;
          }

          await streamChatWithWorkspace(
            response,
            workspace,
            message,
            workspace?.chatMode,
            user,
            thread,
            attachments,
            typeof reasoningEffort === "string" ? reasoningEffort : null,
            picked.choice
          );

          // If thread was renamed emit event to frontend via special `action` response.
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
            multiUserMode: multiUserMode(response),
            LLMSelection: process.env.LLM_PROVIDER || "openai",
            Embedder: process.env.EMBEDDING_ENGINE || "inherit",
            VectorDbSelection: process.env.VECTOR_DB || "lancedb",
            multiModal: Array.isArray(attachments) && attachments?.length !== 0,
            TTSSelection: process.env.TTS_PROVIDER || "native",
            LLMModel: getModelTag(),
          });

          await EventLogs.logEvent(
            "sent_chat",
            {
              workspaceName: workspace.name,
              thread: thread.name,
              ...chatEventModel(workspace, picked.choice),
            },
            user?.id
          );
          response.end();
        } finally {
          stopHeartbeat();
        }
      } catch (e) {
        const classified = classifyStreamError(e);
        console.error(e);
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

module.exports = { chatEndpoints };
