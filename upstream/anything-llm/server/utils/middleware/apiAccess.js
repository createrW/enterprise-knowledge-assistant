const { Workspace } = require("../../models/workspace");
const { validApiKey } = require("./validApiKey");
const { WorkspaceThread } = require("../../models/workspaceThread");
const { ROLES } = require("./multiUserProtected");
const { asyncRoute, HttpError } = require("../http/asyncRoute");
const {
  apiAdminAudit,
  logApiAuthRejection,
} = require("../security/auditActor");

/**
 * 开发者 API（`/api/v1/*`）的访问级别。
 *
 * 每条 `/v1` 路由恰好声明一个级别，紧跟在 `validApiKey` 之后；多用户模式下
 * `validApiKey` 已经解析出调用方（`response.locals.user`）：
 * - `authenticated`：绑定到活跃用户的任意有效 key。
 * - `member`：数据限定在调用方所属的工作区内。
 * - `self`：调用方本人拥有的资源（对话线程、工具调用记录）。
 * - `admin`：实例管理；仅限管理员。
 *
 * 单用户模式下没有按用户区分的身份，只要 key 本身有效，所有级别都放行
 * （行为不变）。
 * 每个中间件都带有 `apiAccessLevel` 属性，以便路由清单测试验证不存在
 * 未声明级别的路由。
 */
const API_ACCESS_LEVELS = Object.freeze({
  authenticated: "authenticated",
  member: "member",
  self: "self",
  admin: "admin",
});

function withLevel(level, middleware) {
  Object.defineProperty(middleware, "apiAccessLevel", { value: level });
  return middleware;
}

function apiUser(response) {
  return response.locals.multiUserMode ? response.locals.user || null : null;
}

function isAdmin(user) {
  return user?.role === ROLES.admin;
}

function notFound(response, message, reason = null) {
  // 多用户模式下，不存在与无权访问一样返回 404（不泄露存在性），统一计为越权拒绝（KTD6）
  if (reason && response.locals.multiUserMode)
    require("../observability/metrics").recordAuthzDenial("v1", reason);
  response.status(404).json({ error: message });
}

const apiAuthenticated = withLevel(
  API_ACCESS_LEVELS.authenticated,
  function apiAuthenticated(_request, response, next) {
    if (response.locals.multiUserMode && !response.locals.user) {
      response.status(401).json({ error: "No valid user for this API key." });
      return;
    }
    next();
  }
);

const apiAdminOnly = withLevel(
  API_ACCESS_LEVELS.admin,
  function apiAdminOnly(_request, response, next) {
    if (!response.locals.multiUserMode) return next();
    if (!isAdmin(response.locals.user)) {
      logApiAuthRejection("admin_required", _request, {
        keyPrefix: response.locals.apiKey?.secretPrefix,
        userId: response.locals.user?.id,
      });
      response.status(403).json({
        error: "This endpoint requires an administrator API key.",
      });
      return;
    }
    next();
  }
);

/**
 * 由路由处理函数自行把结果过滤到调用方的工作区
 * （例如用 `Workspace.whereWithUser` 构建的列表）。
 */
const apiMemberScoped = withLevel(
  API_ACCESS_LEVELS.member,
  function apiMemberScoped(_request, response, next) {
    if (response.locals.multiUserMode && !response.locals.user) {
      response.status(401).json({ error: "No valid user for this API key." });
      return;
    }
    next();
  }
);

/**
 * 由路由处理函数把结果限定为调用方本人的记录（管理员可以看到全部）。
 * 前置条件与 `apiMemberScoped` 相同：多用户模式下 key 必须解析出用户。
 */
const apiSelfScoped = withLevel(
  API_ACCESS_LEVELS.self,
  function apiSelfScoped(request, response, next) {
    return apiMemberScoped(request, response, next);
  }
);

const MALFORMED_BODY = "Request body must be a JSON object.";

/**
 * 解析后的 JSON 请求体。`text/plain` 正文按 JSON 解析（与 `reqBody` 一致）；
 * 无法解析或不是对象时抛出 400，而不是让异步中间件抛出未处理的拒绝。
 * @param {import("express").Request} request
 * @returns {object}
 */
function jsonObjectBody(request) {
  let body = request.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      throw new HttpError(400, MALFORMED_BODY);
    }
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new HttpError(400, MALFORMED_BODY);
  return body;
}

/**
 * 从 JSON 请求体的某个字段取工作区 slug，供 `apiAccess.workspaceBy` 使用。
 * @param {string} field
 * @returns {(request: import("express").Request) => any}
 */
function jsonBodyField(field) {
  const getSlug = (request) => jsonObjectBody(request)[field];
  Object.defineProperty(getSlug, "bodyField", { value: field });
  return getSlug;
}

const slugFromParams = (request) => request.params.slug;
Object.defineProperty(slugFromParams, "paramName", { value: "slug" });

function slugOf(getSlug, request) {
  try {
    return getSlug(request);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    // 取值函数只读取请求本身，抛错说明请求不是预期的形状。
    throw new HttpError(400, "Malformed request.");
  }
}

/**
 * 解析请求所指向的工作区，并要求调用方是其成员。不存在的工作区和调用方不属于
 * 的工作区都返回 404，使响应不会泄露哪些工作区存在。
 * 请求形状不对返回 400，其余异常交给统一错误处理（KTD3）。
 * @param {(request: import("express").Request) => string|null} [getSlug]
 */
function apiWorkspaceMember(getSlug = slugFromParams) {
  const middleware = withLevel(
    API_ACCESS_LEVELS.member,
    asyncRoute(async function apiWorkspaceMember(request, response, next) {
      const slug = slugOf(getSlug, request);
      const workspace = await findWorkspaceForApiUser(response, slug);
      if (!workspace)
        return notFound(
          response,
          `Workspace ${slug} not found.`,
          "workspace_not_visible"
        );
      response.locals.workspace = workspace;
      next();
    })
  );
  // 路由测试据此确认 slug 只来自路由参数或经 jsonBodyField 校验的请求体。
  if (getSlug.paramName)
    Object.defineProperty(middleware, "slugParam", {
      value: getSlug.paramName,
    });
  if (getSlug.bodyField)
    Object.defineProperty(middleware, "slugBodyField", {
      value: getSlug.bodyField,
    });
  return middleware;
}

/**
 * 解析请求所指向的工作区和对话线程。除了工作区成员关系，线程还必须属于调用方
 * （管理员可访问任意线程）。其他情况一律返回 404。
 */
const apiThreadOwner = withLevel(
  API_ACCESS_LEVELS.self,
  asyncRoute(async function apiThreadOwner(request, response, next) {
    const { slug, threadSlug } = request.params;
    const workspace = await findWorkspaceForApiUser(response, slug);
    if (!workspace)
      return notFound(
        response,
        `Workspace ${slug} not found.`,
        "workspace_not_visible"
      );

    const user = apiUser(response);
    const thread = await WorkspaceThread.get({
      slug: String(threadSlug),
      workspace_id: workspace.id,
      ...(user && !isAdmin(user) ? { user_id: user.id } : {}),
    });
    if (!thread)
      return notFound(
        response,
        `Thread ${threadSlug} not found.`,
        "thread_not_visible"
      );

    response.locals.workspace = workspace;
    response.locals.thread = thread;
    next();
  })
);

/**
 * 工作区列表用的 Prisma `where`：只包含调用方的工作区，与
 * `Workspace.whereWithUser` 一致（admin 和 manager 可见所有工作区）。
 * @param {import("express").Response} response
 * @returns {object}
 */
function memberWorkspaceWhere(response) {
  const user = apiUser(response);
  if (!user || [ROLES.admin, ROLES.manager].includes(user.role)) return {};
  return { workspace_users: { some: { user_id: user.id } } };
}

/**
 * 嵌入工作区响应体的线程所用的 Prisma `where`：除非是管理员，调用方只能看到
 * 自己的线程。
 * @param {import("express").Response} response
 * @returns {object}
 */
function visibleThreadsWhere(response) {
  const user = apiUser(response);
  if (!user || isAdmin(user)) return {};
  return { user_id: user.id };
}

async function findWorkspaceForApiUser(response, slug) {
  if (!slug) return null;
  const user = apiUser(response);
  return user
    ? await Workspace.getWithUser(user, { slug: String(slug) })
    : await Workspace.get({ slug: String(slug) });
}

/**
 * 开发者 API 请求所代表的用户。只有管理员可以通过传入 `userId` 代表其他用户
 * 操作；对其他人该参数会被忽略。
 * @param {import("express").Response} response
 * @param {number|string|null} requestedUserId
 * @returns {Promise<object|null>}
 */
async function actingApiUser(response, requestedUserId = null) {
  if (!response.locals.multiUserMode) return null;
  const caller = response.locals.user || null;
  if (!requestedUserId || !isAdmin(caller)) return caller;
  const { User } = require("../../models/user");
  return (await User.get({ id: Number(requestedUserId) })) || null;
}

/**
 * `/v1` 路由的中间件链：`validApiKey` 后面跟恰好一个级别。
 * 每条开发者 API 路由都应使用其中之一注册，而不是只用 `validApiKey`，
 * 例如 `app.get("/v1/workspaces", apiAccess.member, handler)`。
 */
const apiAccess = {
  /** 绑定到活跃用户的任意有效 key。 */
  authenticated: [validApiKey, apiAuthenticated],
  /** 仅限管理员；变更请求写带操作者的审计事件（R8）。 */
  admin: [validApiKey, apiAdminOnly, apiAdminAudit],
  /** 由处理函数把结果限定在调用方工作区内的列表。 */
  member: [validApiKey, apiMemberScoped],
  /** `:slug` 必须是调用方所属的工作区。 */
  workspace: [validApiKey, apiWorkspaceMember()],
  /** 与 `workspace` 相同，用于请求中其他位置的工作区 slug。 */
  workspaceBy: (getSlug) => [validApiKey, apiWorkspaceMember(getSlug)],
  /** `:slug/thread/:threadSlug` 必须是调用方自己的线程。 */
  ownThread: [validApiKey, apiThreadOwner],
  /** 由处理函数把结果限定为调用方本人记录的列表。 */
  ownRecords: [validApiKey, apiSelfScoped],
};

module.exports = {
  apiAccess,
  API_ACCESS_LEVELS,
  apiAuthenticated,
  apiAdminOnly,
  apiMemberScoped,
  apiSelfScoped,
  apiWorkspaceMember,
  apiThreadOwner,
  actingApiUser,
  apiUser,
  isAdmin,
  jsonBodyField,
  jsonObjectBody,
  memberWorkspaceWhere,
  visibleThreadsWhere,
};
