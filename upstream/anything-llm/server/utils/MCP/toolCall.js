const { v4: uuidv4 } = require("uuid");
const { withMCPIdentity } = require("./identity");
const { authorizeToolCall, credentialHeadersFor } = require("./access");
const { ToolCallLog } = require("../../models/toolCallLog");

/** MCP “请求超时”错误码（McpError / ErrorCode.RequestTimeout）。 */
const REQUEST_TIMEOUT_CODE = -32001;

/** 被标记为错误（`isError`）的 MCP 工具结果的文本。 */
function errorTextOf(result) {
  const text = (result?.content || [])
    .filter((part) => part?.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n")
    .slice(0, 500);
  return text || "The tool reported an error.";
}

/**
 * 执行 agent 会话中的一次 MCP tool call（KTD10），按以下顺序：
 * 1. 授权 - 每次调用都重新校验，因为成员关系和工作区的 MCP 白名单
 *    在会话期间可能变化（`denied`）；
 * 2. 凭证 - `per_user` server 使用调用者本人的凭证；没有凭证时
 *    调用直接失败（fail closed），且不会联系 server
 *    （`credential_missing`）；
 * 3. 确认 - 未列入 server 的 `readOnlyTools` 的工具会改动数据：
 *    web 应用每次都询问用户（`approval_rejected`、
 *    `approval_timeout`）；开发者 API 和 CLI 无法询问，因此调用
 *    被拒绝（`approval_required`）；
 * 4. 执行调用，凭证只为本次调用注入 - MCP client 是共享的，
 *    所以凭证通过按调用的 ALS 上下文传递（`succeeded`、
 *    `failed`、`timeout`）。
 * 每次调用都会留下一条带最终状态的调用记录；web 会话还会
 * 收到实时状态卡片（"running"、"awaiting_approval"，最后是最终状态）。
 * @param {Object} params
 * @param {import("./index")} params.layer - MCP 兼容层（共享的 client 与配置）
 * @param {string} params.serverName
 * @param {string} params.toolName
 * @param {string|null} [params.toolDescription]
 * @param {object} params.args
 * @param {object} params.aibitat - 携带 `handlerProps`（invocation、channel、apiKeyPrefix）
 * @param {{headers: object, _meta: object}|null} params.identity - 本会话转发的身份
 * @param {(result: object) => string} params.formatResult - 把工具结果转成给模型的文本
 * @returns {Promise<{status: string, text: string, approved: boolean, result?: object, error?: string, durationMs?: number}>}
 */
async function runMcpToolCall({
  layer,
  serverName,
  toolName,
  toolDescription = null,
  args = {},
  aibitat,
  identity = null,
  formatResult = (result) => JSON.stringify(result),
}) {
  const label = `${serverName}:${toolName}`;
  const props = aibitat?.handlerProps ?? {};
  const invocation = props.invocation ?? null;
  const channel = props.channel === "api" ? "api" : "web";
  const userId = invocation?.user_id ? Number(invocation.user_id) : null;
  const workspaceId = invocation?.workspace_id ?? invocation?.workspace?.id;
  const callId = uuidv4();
  let approved = false;

  /** web 会话的实时状态卡片（不落库）。 */
  const showStatus = (status, extra = {}) => {
    if (channel !== "web") return;
    aibitat?.socket?.send?.("toolCallStatus", {
      id: callId,
      server: serverName,
      tool: toolName,
      args: ToolCallLog.redact(args),
      status,
      ...extra,
    });
  };

  const finish = async (outcome) => {
    await ToolCallLog.record({
      userId,
      workspaceId: workspaceId ?? null,
      channel,
      serverName,
      toolName,
      status: outcome.status,
      approved,
      args,
      result: outcome.result ?? null,
      error: outcome.error ?? null,
      durationMs: outcome.durationMs ?? null,
      apiKeyPrefix: channel === "api" ? props.apiKeyPrefix ?? null : null,
    });
    showStatus(outcome.status, {
      approved,
      error: outcome.error ? ToolCallLog.redactText(outcome.error) : null,
      // 让客户端能用用户的语言解释拒绝和超时。
      reasonCode: outcome.reasonCode ?? null,
      timeoutMs: outcome.timeoutMs ?? null,
      durationMs: outcome.durationMs ?? null,
    });
    return { approved, ...outcome };
  };

  let credential;
  try {
    const access = await authorizeToolCall(invocation, serverName);
    if (!access.allowed)
      return finish({
        status: "denied",
        error: access.reason,
        reasonCode: access.code ?? null,
        text: `The tool ${label} is not available: ${access.reason}`,
      });

    credential = await credentialHeadersFor(
      layer.getCredentialConfig(serverName),
      userId,
      serverName
    );
    if (credential.missing)
      return finish({
        status: "credential_missing",
        error: `No credential for ${serverName} is configured.`,
        text: `The tool ${label} needs the user's own credential for ${serverName}, which is not configured. Tell the user to add it in their account settings (Tool credentials) and then try again.`,
      });

    const readOnly = layer.getReadOnlyTools(serverName).includes(toolName);
    if (!readOnly) {
      if (
        channel === "api" ||
        typeof aibitat?.requestToolApproval !== "function"
      )
        return finish({
          status: "approval_required",
          error: "Tools that change data must be confirmed in the web app.",
          text: `The tool ${label} changes data and must be confirmed by the user in the AnythingLLM web app, so it was not run. Tell the user to run this request in the web app.`,
        });
      showStatus("awaiting_approval");
      const decision = await aibitat.requestToolApproval({
        skillName: label,
        payload: ToolCallLog.maskSecrets(args),
        description: toolDescription,
        requireExplicitApproval: true,
      });
      if (!decision?.approved) {
        const timedOut = decision?.reason === "timeout";
        return finish({
          status: timedOut ? "approval_timeout" : "approval_rejected",
          error: decision?.message ?? null,
          text: timedOut
            ? `The user did not confirm ${label} in time, so it was not run. They can ask again to retry.`
            : `The user did not approve ${label}, so it was not run.`,
        });
      }
      approved = true;
    }
  } catch (error) {
    // 校验本身出错（例如数据库错误）时，调用在发送任何内容之前失败；
    // 它与其他结果一样会写入调用记录。
    const message = error?.message || "An unknown error occurred";
    return finish({
      status: "failed",
      error: message,
      text: `The tool ${label} failed with error: ${message}`,
    });
  }

  const mcp = layer.mcps[serverName];
  if (!mcp) {
    const error = `MCP server ${serverName} is not currently running`;
    return finish({
      status: "failed",
      error,
      text: `The tool ${label} failed: ${error}`,
    });
  }

  showStatus("running");
  const started = Date.now();
  try {
    const result = await withMCPIdentity(
      identity,
      () =>
        mcp.callTool(
          {
            name: toolName,
            arguments: args,
            ...(identity && { _meta: identity._meta }),
          },
          undefined,
          { timeout: layer.getToolCallTimeout(serverName) }
        ),
      credential.headers
    );
    const durationMs = Date.now() - started;
    if (result?.isError) {
      const error = errorTextOf(result);
      return finish({
        status: "failed",
        error,
        result,
        durationMs,
        text: `The tool ${label} failed with error: ${error}`,
      });
    }
    return finish({
      status: "succeeded",
      result,
      durationMs,
      text: formatResult(result),
    });
  } catch (error) {
    const timedOut = error?.code === REQUEST_TIMEOUT_CODE;
    const message = error?.message || "An unknown error occurred";
    return finish({
      status: timedOut ? "timeout" : "failed",
      error: message,
      timeoutMs: timedOut ? layer.getToolCallTimeout(serverName) : null,
      durationMs: Date.now() - started,
      text: `The tool ${label} failed with error: ${message}`,
    });
  }
}

module.exports = { runMcpToolCall };
