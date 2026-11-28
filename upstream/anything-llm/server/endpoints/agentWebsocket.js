const { Telemetry } = require("../models/telemetry");
const {
  WorkspaceAgentInvocation,
} = require("../models/workspaceAgentInvocation");
const { AgentHandler } = require("../utils/agents");
const {
  WEBSOCKET_BAIL_COMMANDS,
  notifySessionExited,
} = require("../utils/agents/aibitat/plugins/websocket");
const { safeJsonParse } = require("../utils/http");
const {
  createRequestContext,
  currentContext,
  runWithContext,
  bindEmitterToContext,
  annotateContext,
} = require("../utils/observability/requestContext");
const { logStructured } = require("../utils/logger");

// Setup listener for incoming messages to relay to socket so it can be handled by agent plugin.
function relayToSocket(message) {
  // Binary frames arrive as a Buffer - normalize so every handler parses a string.
  message = String(message);
  // Tool toggles can arrive while the agent is paused awaiting feedback/approval,
  // so handle them first. The handler ignores (returns false for) any other message.
  if (this.handleToolToggle?.(message)) return;
  if (this.handleFeedback) return this?.handleFeedback?.(message);
  if (this.handleToolApproval) return this?.handleToolApproval?.(message);
  if (this.handleClarificationResponse)
    return this?.handleClarificationResponse?.(message);
  this.checkBailCommand(message);
}

function agentWebsocket(app) {
  if (!app) return;

  // 每个连接一个关联 ID（KTD5）：沿用升级请求经过关联 ID 中间件时生成的上下文，缺失时新建；
  // 连接内的 agent 轮次与工具调用都在这个上下文里，socket 的消息与关闭事件也绑定到它。
  app.ws("/agent-invocation/:uuid", function (socket, request) {
    const context =
      currentContext() ?? createRequestContext({ entry: "agent_ws" });
    return runWithContext(context, () => {
      annotateContext({ entry: "agent_ws" });
      bindEmitterToContext(socket);
      return handleAgentConnection(socket, request, context);
    });
  });
}

async function handleAgentConnection(socket, request, context) {
  const openedAt = Date.now();
  logStructured("info", "agent_ws_connected", {}, context);
  socket.on("close", (code) =>
    logStructured(
      "info",
      "agent_ws_closed",
      { code, duration_ms: Date.now() - openedAt },
      context
    )
  );
  try {
    const uuid = String(request.params.uuid);
    const agentHandler = await new AgentHandler({
      uuid,
      upgradeRequest: request,
    }).init();

    // 在挂载任何监听器之前就拒绝，使该调用对其所有者仍然可用（KTD15）。
    if (agentHandler.socketRefused) {
      agentHandler.log(
        `Socket refused for invocation ${uuid}: no session token of its user.`
      );
      require("../utils/observability/metrics").recordAuthzDenial(
        "socket",
        "session_required"
      );
      socket.close(4401, "Unauthorized");
      return;
    }

    if (!agentHandler.invocation) {
      socket.close();
      return;
    }
    // 之后的日志带上调用所属的用户
    annotateContext({ userId: agentHandler.invocation.user_id ?? null });

    socket.on("message", relayToSocket);
    socket.on("close", () => {
      // Abort the running agent loop (stop button, tab close, disconnect) so
      // in-flight LLM requests are cancelled and no further turns run.
      agentHandler.aibitat?.abort();
      agentHandler.closeAlert();
      WorkspaceAgentInvocation.close(uuid);
      return;
    });

    socket.checkBailCommand = (data) => {
      const content = safeJsonParse(data)?.feedback;
      if (WEBSOCKET_BAIL_COMMANDS.includes(content)) {
        agentHandler.log(
          `User invoked bail command while processing. Closing session now.`
        );
        // aibitat may not exist yet if the bail arrives while the session
        // is still being built - closing the socket alone is enough then.
        agentHandler.aibitat?.abort();
        notifySessionExited(socket, content);
        socket.close();
        return;
      }
    };

    await Telemetry.sendTelemetry("agent_chat_started");
    await agentHandler.createAIbitat({ socket });
    // Socket can close while aibitat is being built - don't start a session nobody is listening to.
    if (socket.readyState !== socket.OPEN) return;
    await agentHandler.startAgentCluster();
  } catch (e) {
    console.error(e.message, e);
    socket?.send(JSON.stringify({ type: "wssFailure", content: e.message }));
    socket?.close();
  }
}

module.exports = { agentWebsocket };
