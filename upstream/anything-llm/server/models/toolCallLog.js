const prisma = require("../utils/prisma");
const { toBoundedInt } = require("../utils/http");
const { ROLES } = require("../utils/middleware/multiUserProtected");
const { User } = require("./user");
const {
  redact,
  redactText,
  maskSecrets,
  truncate,
} = require("../utils/security/redact");

/**
 * MCP 工具调用的调用记录，调用方为 agent（KTD10）。每次调用最终恰好处于
 * 下列状态之一；“running”和“awaiting approval”只在实时显示，
 * 从不存储。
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

const MAX_PREVIEW_LENGTH = 500;
const MAX_ERROR_LENGTH = 500;
const PAGE_SIZE = 50;
// 生成预览时最多读取的文本长度：预览只有 500 字，不必解析整份结果（tools-6）。
const MAX_PREVIEW_SOURCE = 16 * 1024;

/**
 * 工具结果的简短、已脱敏预览：取文本部分，JSON 结果
 * 按参数的方式脱敏。
 * @param {object|null} result - MCP CallToolResult
 * @returns {string|null}
 */
function previewOf(result) {
  if (!result) return null;
  let text = "";
  for (const part of result.content || []) {
    if (part?.type !== "text" || !part.text) continue;
    text += (text ? "\n" : "") + String(part.text);
    if (text.length >= MAX_PREVIEW_SOURCE) break;
  }
  if (!text) return null;
  let shown;
  if (text.length < MAX_PREVIEW_SOURCE) {
    try {
      shown = JSON.stringify(redact(JSON.parse(text)));
    } catch {
      shown = redactText(text);
    }
  } else {
    // 超长的结果不做 JSON 解析，只对开头一段脱敏后截断。
    shown = redactText(text.slice(0, MAX_PREVIEW_SOURCE));
  }
  return truncate(shown, MAX_PREVIEW_LENGTH);
}

/** 没有任何记录的一页；页码仍按请求规整。 */
function emptyPage(page) {
  return {
    logs: [],
    total: 0,
    page: toBoundedInt(page, 1, { min: 1 }),
    pageSize: PAGE_SIZE,
  };
}

const ToolCallLog = {
  statuses: TOOL_CALL_STATUSES,
  redact,
  maskSecrets,
  redactText,
  previewOf,

  /**
   * 记录一次工具调用的结果。绝不抛出异常：记录调用不得改变
   * agent 所看到的内容。
   * @param {Object} entry
   * @param {number|null} entry.userId
   * @param {number|null} entry.workspaceId
   * @param {"web"|"api"} entry.channel
   * @param {string} entry.serverName
   * @param {string} entry.toolName
   * @param {string} entry.status - TOOL_CALL_STATUSES 之一
   * @param {boolean} [entry.approved] - 用户已先确认该调用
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
   * 日志的一页，按时间倒序。用户只能拿到自己的记录；
   * 管理员可拿到所有人的记录，并可按用户过滤。
   * @param {Object} params
   * @param {object|null} params.user - 单用户模式下为 null（可看到全部）
   * @param {boolean} params.isAdmin
   * @param {number|null} [params.userId] - 仅管理员
   * @param {string|null} [params.status]
   * @param {number} [params.page] - 从 1 起算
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
    const current = toBoundedInt(page, 1, { min: 1 });
    if (user && !isAdmin) where.userId = user.id;
    else if (userId) {
      // 不是安全整数的用户 id 不会匹配任何记录，直接返回空页，不交给 Prisma：
      // NaN 会被它当成 null（匹配没有用户的记录），过大的值会让它抛错。
      if (!Number.isSafeInteger(Number(userId))) return emptyPage(page);
      where.userId = Number(userId);
    }
    if (status && TOOL_CALL_STATUSES.includes(status)) where.status = status;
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

  /**
   * 按调用方的身份返回一页日志。Web 端点与 `/v1` 端点共用这一条可见性规则：
   * 普通用户只能看到本人的记录，查询里的 `userId` 被忽略；管理员看到所有人的
   * 记录（附带用户名），可以按用户过滤，也可以用 `scope=mine` 只看本人的。
   * 单用户模式下没有调用方，返回全部记录。
   * @param {Object} params
   * @param {object|null} params.user - 调用方；单用户模式下为 null
   * @param {boolean} params.multiUser
   * @param {{page?: any, status?: string, userId?: any, scope?: string}} [params.query]
   * @returns {Promise<{logs: object[], total: number, page: number, pageSize: number, scope: "all"|"mine", statuses: string[]}>}
   */
  listVisibleTo: async function ({ user = null, multiUser = false, query }) {
    const {
      page = 1,
      status = null,
      userId = null,
      scope = null,
    } = query || {};
    // 多用户模式下必须有调用方。两个入口的中间件都会先拒绝没有用户的请求，
    // 这里再默认拒绝一次，避免以后的调用方绕过中间件时读到全部记录。
    if (multiUser && !user)
      return {
        ...emptyPage(page),
        scope: "mine",
        statuses: TOOL_CALL_STATUSES,
      };

    const seesAll =
      (!multiUser || user?.role === ROLES.admin) && scope !== "mine";
    const result = await this.list({
      user: multiUser ? user : null,
      isAdmin: seesAll,
      userId: seesAll ? userId : null,
      status,
      page,
    });

    let logs = result.logs;
    if (seesAll && multiUser) {
      const ids = [...new Set(logs.map((log) => log.userId).filter(Boolean))];
      const users = ids.length ? await User.where({ id: { in: ids } }) : [];
      const usernames = new Map(users.map((u) => [u.id, u.username]));
      logs = logs.map((log) => ({
        ...log,
        username: usernames.get(log.userId) ?? null,
      }));
    }
    return {
      ...result,
      logs,
      scope: seesAll ? "all" : "mine",
      statuses: TOOL_CALL_STATUSES,
    };
  },
};

module.exports = { ToolCallLog };
