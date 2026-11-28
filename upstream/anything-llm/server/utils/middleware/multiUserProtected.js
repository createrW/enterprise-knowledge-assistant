const { SystemSettings } = require("../../models/systemSettings");
const { userFromSession } = require("../http");
const { multiUserModeOrReject } = require("../security/multiUserMode");
const ROLES = {
  all: "<all>",
  admin: "admin",
  manager: "manager",
  default: "default",
};
const DEFAULT_ROLES = [ROLES.admin, ROLES.admin];

/**
 * Explicitly check that single user mode is enabled as well as that the
 * requesting user has the appropriate role to modify or call the URL.
 * @returns {function}
 */
async function isSingleUserMode(_request, response, next) {
  // 读取失败时不能当成单用户模式放行（KTD4）。
  const multiUserMode = await multiUserModeOrReject(response);
  if (multiUserMode === null) return;
  if (multiUserMode) return response.sendStatus(401).end();
  next();
  return;
}

/**
 * 角色中间件用的多用户模式：优先用前面的鉴权中间件已经读到的值；
 * 需要重新读取且读取失败时已响应 503，返回 null（KTD4）。
 */
async function roleCheckMultiUserMode(response) {
  if (response.locals?.multiUserMode != null)
    return response.locals.multiUserMode;
  return await multiUserModeOrReject(response);
}

/**
 * Explicitly check that multi user mode is enabled as well as that the
 * requesting user has the appropriate role to modify or call the URL.
 * @param {string[]} allowedRoles - The roles that are allowed to access the route
 * @returns {function}
 */
/** 角色不满足路由要求：计为越权拒绝（KTD6）。 */
function roleDenied(response) {
  require("../observability/metrics").recordAuthzDenial("web", "role_required");
  return response.sendStatus(401).end();
}

function strictMultiUserRoleValid(allowedRoles = DEFAULT_ROLES) {
  return async (request, response, next) => {
    // If the access-control is allowable for all - skip validations and continue;
    if (allowedRoles.includes(ROLES.all)) {
      next();
      return;
    }

    const multiUserMode = await roleCheckMultiUserMode(response);
    if (multiUserMode === null) return;
    if (!multiUserMode) return response.sendStatus(401).end();

    let user;
    try {
      user =
        response.locals?.user ?? (await userFromSession(request, response));
    } catch (error) {
      return next(error);
    }
    if (allowedRoles.includes(user?.role)) {
      next();
      return;
    }
    return roleDenied(response);
  };
}

/**
 * Apply role permission checks IF the current system is in multi-user mode.
 * This is relevant for routes that are shared between MUM and single-user mode.
 * @param {string[]} allowedRoles - The roles that are allowed to access the route
 * @returns {function}
 */
function flexUserRoleValid(allowedRoles = DEFAULT_ROLES) {
  return async (request, response, next) => {
    // If the access-control is allowable for all - skip validations and continue;
    // It does not matter if multi-user or not.
    if (allowedRoles.includes(ROLES.all)) {
      next();
      return;
    }

    // Bypass if not in multi-user mode
    const multiUserMode = await roleCheckMultiUserMode(response);
    if (multiUserMode === null) return;
    if (!multiUserMode) {
      next();
      return;
    }

    let user;
    try {
      user =
        response.locals?.user ?? (await userFromSession(request, response));
    } catch (error) {
      return next(error);
    }
    if (allowedRoles.includes(user?.role)) {
      next();
      return;
    }
    return roleDenied(response);
  };
}

// Middleware check on a public route if the instance is in a valid
// multi-user set up.
async function isMultiUserSetup(_request, response, next) {
  const multiUserMode = await SystemSettings.isMultiUserMode();
  if (!multiUserMode) {
    response.status(403).json({
      error: "Invalid request",
    });
    return;
  }

  next();
  return;
}

module.exports = {
  ROLES,
  isSingleUserMode,
  strictMultiUserRoleValid,
  flexUserRoleValid,
  isMultiUserSetup,
};
