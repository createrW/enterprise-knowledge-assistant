const { Workspace } = require("../../models/workspace");
const { validApiKey } = require("./validApiKey");
const { WorkspaceThread } = require("../../models/workspaceThread");
const { ROLES } = require("./multiUserProtected");

/**
 * Access levels for the developer API (`/api/v1/*`).
 *
 * Every `/v1` route declares exactly one level, placed right after `validApiKey`,
 * which has already resolved the caller (`response.locals.user`) in multi-user mode:
 * - `authenticated`: any valid key bound to an active user.
 * - `member`: data scoped to the workspaces the caller belongs to.
 * - `self`: resources the caller owns inside such a workspace (threads).
 * - `admin`: instance management; administrators only.
 *
 * In single-user mode there is no per-user identity, so every level passes once the
 * key itself is valid (unchanged behavior).
 * Each middleware carries an `apiAccessLevel` property so the route inventory test
 * can verify that no route is left without a level.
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

function notFound(response, message) {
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
      response.status(403).json({
        error: "This endpoint requires an administrator API key.",
      });
      return;
    }
    next();
  }
);

/**
 * Results are filtered to the caller's workspaces by the route handler itself
 * (e.g. listings built with `Workspace.whereWithUser`).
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
 * Resolve the workspace addressed by the request and require the caller to be a
 * member of it. Unknown workspaces and workspaces the caller does not belong to are
 * both reported as 404 so the response does not reveal which workspaces exist.
 * @param {(request: import("express").Request) => string|null} [getSlug]
 */
function apiWorkspaceMember(getSlug = (request) => request.params.slug) {
  return withLevel(
    API_ACCESS_LEVELS.member,
    async function apiWorkspaceMember(request, response, next) {
      const slug = getSlug(request);
      const workspace = await findWorkspaceForApiUser(response, slug);
      if (!workspace) return notFound(response, `Workspace ${slug} not found.`);
      response.locals.workspace = workspace;
      next();
    }
  );
}

/**
 * Resolve the workspace and the thread addressed by the request. Besides workspace
 * membership, the thread must belong to the caller (administrators may access any
 * thread). Anything else is reported as 404.
 */
const apiThreadOwner = withLevel(
  API_ACCESS_LEVELS.self,
  async function apiThreadOwner(request, response, next) {
    const { slug, threadSlug } = request.params;
    const workspace = await findWorkspaceForApiUser(response, slug);
    if (!workspace) return notFound(response, `Workspace ${slug} not found.`);

    const user = apiUser(response);
    const thread = await WorkspaceThread.get({
      slug: String(threadSlug),
      workspace_id: workspace.id,
      ...(user && !isAdmin(user) ? { user_id: user.id } : {}),
    });
    if (!thread) return notFound(response, `Thread ${threadSlug} not found.`);

    response.locals.workspace = workspace;
    response.locals.thread = thread;
    next();
  }
);

/**
 * Prisma `where` for workspace listings: only the caller's workspaces, mirroring
 * `Workspace.whereWithUser` (admins and managers see every workspace).
 * @param {import("express").Response} response
 * @returns {object}
 */
function memberWorkspaceWhere(response) {
  const user = apiUser(response);
  if (!user || [ROLES.admin, ROLES.manager].includes(user.role)) return {};
  return { workspace_users: { some: { user_id: user.id } } };
}

/**
 * Prisma `where` for threads embedded in workspace payloads: callers only see their
 * own threads unless they are an administrator.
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
 * The user a developer API request acts as. Only administrators may act on behalf
 * of another user by passing `userId`; for everyone else it is ignored.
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
 * Middleware chains for `/v1` routes: `validApiKey` followed by exactly one level.
 * Register every developer API route with one of these instead of `validApiKey`
 * alone, e.g. `app.get("/v1/workspaces", apiAccess.member, handler)`.
 */
const apiAccess = {
  /** Any valid key bound to an active user. */
  authenticated: [validApiKey, apiAuthenticated],
  /** Administrators only. */
  admin: [validApiKey, apiAdminOnly],
  /** Listings whose results the handler scopes to the caller's workspaces. */
  member: [validApiKey, apiMemberScoped],
  /** `:slug` must be a workspace the caller belongs to. */
  workspace: [validApiKey, apiWorkspaceMember()],
  /** Same as `workspace`, for a workspace slug found elsewhere in the request. */
  workspaceBy: (getSlug) => [validApiKey, apiWorkspaceMember(getSlug)],
  /** `:slug/thread/:threadSlug` must be the caller's own thread. */
  ownThread: [validApiKey, apiThreadOwner],
};

module.exports = {
  apiAccess,
  API_ACCESS_LEVELS,
  apiAuthenticated,
  apiAdminOnly,
  apiMemberScoped,
  apiWorkspaceMember,
  apiThreadOwner,
  actingApiUser,
  apiUser,
  isAdmin,
  memberWorkspaceWhere,
  visibleThreadsWhere,
};
