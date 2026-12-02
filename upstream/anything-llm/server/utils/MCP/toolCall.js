const { v4: uuidv4 } = require("uuid");
const { withMCPIdentity } = require("./identity");
const { authorizeToolCall, credentialHeadersFor } = require("./access");
const { ToolCallLog } = require("../../models/toolCallLog");
const { redactText } = require("../security/redact");

/** MCP “请求超时”错误码（McpError / ErrorCode.RequestTimeout）。 */
const REQUEST_TIMEOUT_CODE = -32001;

/** 工具结果进入模型与调用记录之前的大小上限（字节，默认 256 KB）。 */
function toolResultMaxBytes() {
  const value = Number(process.env.TOOL_RESULT_MAX_BYTES);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 256 * 1024;
}

/** 按 UTF-8 字节截断，不留下被截开的半个字符。 */
function sliceUtf8(text, maxBytes) {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return text;
  return bytes
    .subarray(0, maxBytes)
    .toString("utf8")
    .replace(/\uFFFD+$/, "");
}

/**
 * 把工具结果限制在上限之内（U6，tools-6）：文本按字节截断，超出上限的其余内容块
 * 丢弃，并追加一条截断说明，让模型知道结果不完整。没超过上限时原样返回。
 * @param {object|null} result - MCP CallToolResult
 * @param {number} [maxBytes]
 * @returns {object|null}
 */
function limitToolResult(result, maxBytes = toolResultMaxBytes()) {
  if (!result || typeof result !== "object") return result;
  const parts = Array.isArray(result.content) ? result.content : [];
  const sizeOf = (part) =>
    part?.type === "text" && typeof part.text === "string"
      ? Buffer.byteLength(part.text, "utf8")
      : Buffer.byteLength(JSON.stringify(part) ?? "", "utf8");
  const structuredBytes =
    result.structuredContent === undefined
      ? 0
      : Buffer.byteLength(
          JSON.stringify(result.structuredContent) ?? "",
          "utf8"
        );
  const total =
    parts.reduce((sum, part) => sum + sizeOf(part), 0) + structuredBytes;
  if (total <= maxBytes) return result;

  const kept = [];
  let used = 0;
  for (const part of parts) {
    const size = sizeOf(part);
    if (used + size <= maxBytes) {
      kept.push(part);
      used += size;
      continue;
    }
    if (part?.type === "text" && typeof part.text === "string") {
      const room = maxBytes - used;
      if (room > 0) kept.push({ ...part, text: sliceUtf8(part.text, room) });
    }
    break;
  }
  const { structuredContent: _dropped, ...rest } = result;
  return {
    ...rest,
    content: [
      ...kept,
      {
        type: "text",
        text: `[Tool result truncated: ${total} bytes exceeded the ${maxBytes}-byte limit; the rest was not passed on.]`,
      },
    ],
  };
}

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
 *    （`credential_missing`）；凭证只经由连着它被解析时所依据
 *    地址的 client 发出；
 * 3. 确认 - 未列入 server 的 `readOnlyTools` 的工具会改动数据：
 *    web 应用每次都询问用户（`approval_rejected`、
 *    `approval_timeout`）；开发者 API 和 CLI 无法询问，因此调用
 *    被拒绝（`approval_required`）；批准之后、发送之前，1 和 2 按
 *    此刻的状态重做一遍：审批最长要等 120 秒，这期间 server 的
 *    地址、授权、凭证都可能变化；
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
async function runMcpToolCall(params) {
  // 工具调用在一个子 span 中执行（KTD7）
  const { withSpan } = require("../observability/tracing");
  return withSpan(
    "tool.call",
    {
      "ckb.tool.server": String(params?.serverName ?? ""),
      "ckb.tool.name": String(params?.toolName ?? ""),
    },
    async (span) => {
      const outcome = await runMcpToolCallInner(params);
      span?.setAttribute("ckb.tool.status", String(outcome?.status ?? ""));
      return outcome;
    }
  );
}

async function runMcpToolCallInner({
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
    // 指标（KTD6）：每次调用按最终状态计数；被拒绝的调用另计入越权拒绝
    const metrics = require("../observability/metrics");
    metrics.recordToolCall({
      server: serverName,
      status: outcome.status,
      durationSeconds:
        outcome.durationMs != null ? outcome.durationMs / 1000 : undefined,
    });
    if (outcome.status === "denied")
      metrics.recordAuthzDenial("tool", outcome.reasonCode || "denied");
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

  let mcp;
  let policy;
  let credential;

  /**
   * 发送之前的全部校验，顺序与发现路径（utils/MCP/index.js）一致：先取 client，再取配置
   * 快照，然后授权、工具是否被停用、凭证（按这份快照的 notBefore 与 urlHash 解析）。
   * 通过时返回 null，并把本次依据的 mcp、policy、credential 留在外层；否则返回要结束
   * 这次调用的结果。需要审批的调用在批准之后还会再做一遍（9.1）。
   */
  const verify = async () => {
    mcp = layer.mcps[serverName];

    // 本次调用依据的配置快照：配置文件缺失或损坏、server 已被删除时一律拒绝（tools-10）。
    try {
      policy = layer.toolPolicy(serverName);
    } catch (error) {
      return {
        status: "denied",
        error: error.message,
        reasonCode: "mcp_config_unavailable",
        text: `The tool ${label} is not available: ${error.message}`,
      };
    }

    const access = await authorizeToolCall(invocation, serverName);
    if (!access.allowed)
      return {
        status: "denied",
        error: access.reason,
        reasonCode: access.code ?? null,
        text: `The tool ${label} is not available: ${access.reason}`,
      };

    // 管理员在会话进行中停用了该工具：会话加载时的工具列表已经过时（tools-3）。
    if (policy.suppressedTools.includes(toolName))
      return {
        status: "denied",
        error: `The tool ${label} has been disabled by an administrator.`,
        reasonCode: "tool_disabled",
        text: `The tool ${label} has been disabled by an administrator, so it was not run.`,
      };

    credential = await credentialHeadersFor(
      policy.credentialConfig,
      userId,
      serverName,
      { notBefore: policy.credentialsResetAt, urlHash: policy.urlHash }
    );
    // 凭证只能经由连着它被解析时所依据地址的 client 发出：审批等待期间 server 被改到别的
    // 地址时，client 已经换成连着新地址的那个。client 没有记录地址时同样不发送。
    if (credential.headers && mcp && mcp.ckbUrlHash !== policy.urlHash)
      credential = { headers: null, missing: true, needsReconfirm: true };
    if (credential.missing)
      return {
        status: "credential_missing",
        error: credential.needsReconfirm
          ? `The credential for ${serverName} must be confirmed again.`
          : `No credential for ${serverName} is configured.`,
        reasonCode: credential.needsReconfirm
          ? "credential_needs_reconfirm"
          : null,
        text: credential.needsReconfirm
          ? `The tool ${label} needs the user's credential for ${serverName}, which must be confirmed again. Tell the user to save it again in their account settings (Tool credentials) and then try again.`
          : `The tool ${label} needs the user's own credential for ${serverName}, which is not configured. Tell the user to add it in their account settings (Tool credentials) and then try again.`,
      };
    return null;
  };

  try {
    const refused = await verify();
    if (refused) return finish(refused);

    // 安全默认：仅当显式启用 CKB_AUTO_APPROVE_TOOLS=1 且通道为 Web 会话时跳过审批；API/CLI 通道永不自动放行写操作
    const autoApprove =
      channel === "web" && process.env.CKB_AUTO_APPROVE_TOOLS === "1";
    const readOnly = autoApprove || policy.readOnlyTools.includes(toolName);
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

      // 审批最长要等 120 秒（9.1）：这期间 server 的地址、授权、凭证都可能变了。发送之前
      // 按同样的顺序再校验一遍，依据的是此刻的状态，而不是调用开始时的快照。
      const refusedAfterApproval = await verify();
      if (refusedAfterApproval) return finish(refusedAfterApproval);
    }
  } catch (error) {
    // 校验本身出错（例如数据库错误）时，调用在发送任何内容之前失败；
    // 它与其他结果一样会写入调用记录。
    const message = error?.message || "An unknown error occurred";
    return finish({
      status: "failed",
      error: message,
      text: `The tool ${label} failed with error: ${redactText(message)}`,
    });
  }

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
    const raw = await withMCPIdentity(
      identity,
      () =>
        mcp.callTool(
          {
            name: toolName,
            arguments: args,
            ...(identity && { _meta: identity._meta }),
          },
          undefined,
          { timeout: policy.timeoutMs }
        ),
      credential.headers
    );
    const result = limitToolResult(raw);
    const durationMs = Date.now() - started;
    if (result?.isError) {
      const error = errorTextOf(result);
      return finish({
        status: "failed",
        error,
        result,
        durationMs,
        text: `The tool ${label} failed with error: ${redactText(error)}`,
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
      timeoutMs: timedOut ? policy.timeoutMs : null,
      durationMs: Date.now() - started,
      text: `The tool ${label} failed with error: ${redactText(message)}`,
    });
  }
}

module.exports = { runMcpToolCall, limitToolResult };
