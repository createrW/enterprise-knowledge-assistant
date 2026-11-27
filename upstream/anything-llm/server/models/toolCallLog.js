const prisma = require("../utils/prisma");
const { toBoundedInt } = require("../utils/http");

/**
 * Audit log of MCP tool calls made by agents (KTD10). Every call ends in exactly
 * one of these statuses; "running" and "awaiting approval" are only shown live
 * and never stored.
 */
const TOOL_CALL_STATUSES = [
  "succeeded",
  "failed",
  "denied",
  "credential_missing",
  "approval_required",
  "approval_rejected",
  "approval_timeout",
  "timeout",
];

/** Argument names whose values are never stored. */
const SENSITIVE_KEY =
  /(token|secret|passw(or)?d|authori[sz]ation|api[-_]?key|access[-_]?key|private[-_]?key|credential|cookie)/i;
const MASK = "********";
const MAX_VALUE_LENGTH = 200;
const MAX_PREVIEW_LENGTH = 500;
const MAX_ERROR_LENGTH = 500;
const PAGE_SIZE = 50;

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Arguments as stored: values of sensitive-looking keys masked, credentials
 * inside free text masked, long strings and lists truncated, deep structures
 * cut off.
 * @param {unknown} value
 * @returns {unknown}
 */
function redact(value, depth = 0) {
  if (typeof value === "string")
    return truncate(redactText(value), MAX_VALUE_LENGTH);
  if (Array.isArray(value))
    return value.slice(0, 20).map((item) => redact(item, depth + 1));
  if (value && typeof value === "object") {
    if (depth >= 4) return "[…]";
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SENSITIVE_KEY.test(key) ? MASK : redact(item, depth + 1),
      ])
    );
  }
  return value;
}

/**
 * Arguments as shown for confirmation: credentials masked as in the audit log,
 * but nothing truncated or cut off, so the user approves everything else that
 * will actually be sent.
 * @param {unknown} value
 * @returns {unknown}
 */
function maskSecrets(value) {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SENSITIVE_KEY.test(key) ? MASK : maskSecrets(item),
      ])
    );
  return value;
}

/** Mask credentials that appear inside free text (e.g. an error or a result). */
function redactText(text = "") {
  return String(text)
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, `$1${MASK}`)
    .replace(
      /((?:token|secret|password|api[-_]?key|credential)["']?\s*[:=]\s*["']?)[^\s"',;)}]+/gi,
      `$1${MASK}`
    );
}

/**
 * Short, redacted preview of a tool result: the text parts, with JSON results
 * redacted like arguments.
 * @param {object|null} result - MCP CallToolResult
 * @returns {string|null}
 */
function previewOf(result) {
  if (!result) return null;
  const text = (result.content || [])
    .filter((part) => part?.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n");
  if (!text) return null;
  let shown;
  try {
    shown = JSON.stringify(redact(JSON.parse(text)));
  } catch {
    shown = redactText(text);
  }
  return truncate(shown, MAX_PREVIEW_LENGTH);
}

const ToolCallLog = {
  statuses: TOOL_CALL_STATUSES,
  redact,
  maskSecrets,
  redactText,
  previewOf,

  /**
   * Record the outcome of one tool call. Never throws: auditing must not change
   * what the agent sees.
   * @param {Object} entry
   * @param {number|null} entry.userId
   * @param {number|null} entry.workspaceId
   * @param {"web"|"api"} entry.channel
   * @param {string} entry.serverName
   * @param {string} entry.toolName
   * @param {string} entry.status - one of TOOL_CALL_STATUSES
   * @param {boolean} [entry.approved] - the user confirmed the call first
   * @param {object} [entry.args]
   * @param {object|null} [entry.result]
   * @param {string|null} [entry.error]
   * @param {number|null} [entry.durationMs]
   * @param {string|null} [entry.apiKeyPrefix]
   * @returns {Promise<object|null>}
   */
  record: async function ({
    userId = null,
    workspaceId = null,
    channel,
    serverName,
    toolName,
    status,
    approved = false,
    args = {},
    result = null,
    error = null,
    durationMs = null,
    apiKeyPrefix = null,
  }) {
    if (!TOOL_CALL_STATUSES.includes(status)) return null;
    try {
      return await prisma.tool_call_logs.create({
        data: {
          userId: userId ? Number(userId) : null,
          workspaceId: workspaceId ? Number(workspaceId) : null,
          channel: channel === "api" ? "api" : "web",
          serverName: String(serverName),
          toolName: String(toolName),
          status,
          approved: !!approved,
          arguments: JSON.stringify(redact(args ?? {})),
          resultPreview: previewOf(result),
          error: error ? truncate(redactText(error), MAX_ERROR_LENGTH) : null,
          durationMs: Number.isFinite(durationMs)
            ? Math.round(durationMs)
            : null,
          apiKeyPrefix: apiKeyPrefix || null,
        },
      });
    } catch (e) {
      console.error("ToolCallLog.record", e.message);
      return null;
    }
  },

  /**
   * A page of the log, newest first. Users only ever get their own records;
   * administrators get everyone's and may filter by user.
   * @param {Object} params
   * @param {object|null} params.user - null in single-user mode (sees everything)
   * @param {boolean} params.isAdmin
   * @param {number|null} [params.userId] - administrators only
   * @param {string|null} [params.status]
   * @param {number} [params.page] - 1-based
   * @returns {Promise<{logs: object[], total: number, page: number, pageSize: number}>}
   */
  list: async function ({
    user = null,
    isAdmin = false,
    userId = null,
    status = null,
    page = 1,
  }) {
    const where = {};
    if (user && !isAdmin) where.userId = user.id;
    else if (userId) where.userId = Number(userId);
    if (status && TOOL_CALL_STATUSES.includes(status)) where.status = status;
    const current = toBoundedInt(page, 1, { min: 1 });
    const [total, rows] = await Promise.all([
      prisma.tool_call_logs.count({ where }),
      prisma.tool_call_logs.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (current - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
    ]);
    return { logs: rows, total, page: current, pageSize: PAGE_SIZE };
  },
};

module.exports = { ToolCallLog };
