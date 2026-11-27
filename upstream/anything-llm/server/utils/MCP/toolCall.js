const { v4: uuidv4 } = require("uuid");
const { withMCPIdentity } = require("./identity");
const { authorizeToolCall, credentialHeadersFor } = require("./access");
const { ToolCallLog } = require("../../models/toolCallLog");

/** MCP "request timed out" error code (McpError / ErrorCode.RequestTimeout). */
const REQUEST_TIMEOUT_CODE = -32001;

/** Text of an MCP tool result reported as an error (`isError`). */
function errorTextOf(result) {
  const text = (result?.content || [])
    .filter((part) => part?.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n")
    .slice(0, 500);
  return text || "The tool reported an error.";
}

/**
 * Run one MCP tool call of an agent session (KTD10), in order:
 * 1. authorization - checked again on every call, because membership and the
 *    workspace's MCP allowlist can change during a session (`denied`);
 * 2. credential - a `per_user` server gets the caller's own credential; without
 *    one the call fails closed and the server is never contacted
 *    (`credential_missing`);
 * 3. confirmation - a tool not listed in the server's `readOnlyTools` changes
 *    data: the web app asks the user every time (`approval_rejected`,
 *    `approval_timeout`); the developer API and CLI cannot, so the call is
 *    refused (`approval_required`);
 * 4. the call, with the credential injected for this call only - the MCP client
 *    is shared, so it travels in the per-call ALS context (`succeeded`,
 *    `failed`, `timeout`).
 * Every call leaves one audit record with its final status; web sessions also
 * get live status cards ("running", "awaiting_approval", then the final one).
 * @param {Object} params
 * @param {import("./index")} params.layer - the MCP compatibility layer (shared clients and config)
 * @param {string} params.serverName
 * @param {string} params.toolName
 * @param {string|null} [params.toolDescription]
 * @param {object} params.args
 * @param {object} params.aibitat - carries `handlerProps` (invocation, channel, apiKeyPrefix)
 * @param {{headers: object, _meta: object}|null} params.identity - forwarded identity for this session
 * @param {(result: object) => string} params.formatResult - turns a tool result into text for the model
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

  /** Live status card for web sessions (never stored). */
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
      // Lets the client explain denials and timeouts in the user's language.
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
    // A check that breaks (e.g. a database error) fails the call before
    // anything is sent; it is audited like any other outcome.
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
