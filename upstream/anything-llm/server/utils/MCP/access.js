const { safeJsonParse } = require("../http");

/**
 * Who may use which MCP server, and with which credential (KTD10).
 * - A workspace (department) lists the MCP servers its members may use in
 *   `allowedMcpServers`; without a list it may use none.
 * - Servers in `per_user` credential mode get the calling user's own credential.
 */

/** @returns {string[]} MCP server names the workspace may use */
function allowedMcpServersOf(workspace = {}) {
  const list = safeJsonParse(workspace?.allowedMcpServers, []);
  return Array.isArray(list)
    ? list.filter((name) => typeof name === "string" && name)
    : [];
}

/** @returns {boolean} */
function isServerAllowed(workspace, serverName) {
  return allowedMcpServersOf(workspace).includes(serverName);
}

/** Normalized MCP allowlist for storage (JSON text, or null when empty). */
function serializeMcpAllowlist(value) {
  if (!Array.isArray(value)) return null;
  const names = [
    ...new Set(
      value
        .filter((name) => typeof name === "string" && name.trim())
        .map((name) => name.trim())
    ),
  ];
  return names.length ? JSON.stringify(names) : null;
}

/**
 * Check the MCP allowlist of a workspace update: a list of configured MCP
 * server names, changed by administrators only. Forms send every field on each
 * save, so a list equal to the stored one is not a change.
 * @param {object} workspace - current workspace record ({} when creating one)
 * @param {object} updates - request body
 * @param {{isAdmin: boolean}} actor
 * @returns {{status: number, code: string, params?: object, error: string}|null} null when the update may proceed
 */
function checkMcpSettingsUpdate(workspace = {}, updates = {}, { isAdmin }) {
  if (!Object.prototype.hasOwnProperty.call(updates, "allowedMcpServers"))
    return null;
  const raw = updates.allowedMcpServers;
  if (!Array.isArray(raw))
    return {
      status: 400,
      code: "mcp_allowlist_invalid",
      error: "allowedMcpServers must be a list of MCP server names.",
    };
  if (serializeMcpAllowlist(raw) === (workspace.allowedMcpServers ?? null))
    return null;
  if (!isAdmin)
    return {
      status: 403,
      code: "mcp_allowlist_admin_only",
      error: "Only administrators can change the MCP servers of a workspace.",
    };
  const MCPCompatibilityLayer = require(".");
  const known = new Set(
    new MCPCompatibilityLayer().mcpServerConfigs.map(({ name }) => name)
  );
  const unknown = raw.find(
    (name) => typeof name !== "string" || !known.has(name.trim())
  );
  if (unknown !== undefined)
    return {
      status: 400,
      code: "mcp_server_unknown",
      params: { server: String(unknown) },
      error: `Unknown MCP server: ${unknown}`,
    };
  return null;
}

/**
 * Re-check on every tool call (membership and the allowlist can change during a
 * session) that the invocation's user may use the server in its workspace.
 * @param {{workspace_id?: number, workspace?: {id: number}, user_id?: number|null}} invocation
 * @param {string} serverName
 * @returns {Promise<{allowed: true, workspace: object, user: object|null} | {allowed: false, code: string, reason: string}>}
 *   `code` names the reason for clients that show it in the user's language.
 */
async function authorizeToolCall(invocation, serverName) {
  const { Workspace } = require("../../models/workspace");
  const deny = (code, reason) => ({ allowed: false, code, reason });
  const workspaceId = invocation?.workspace_id ?? invocation?.workspace?.id;
  if (!workspaceId)
    return deny("no_workspace", "The agent session has no workspace.");
  const workspace = await Workspace.get({ id: Number(workspaceId) });
  if (!workspace)
    return deny("workspace_missing", "The workspace no longer exists.");
  if (!isServerAllowed(workspace, serverName))
    return deny(
      "server_not_allowed",
      `The workspace is not allowed to use ${serverName}.`
    );

  const userId = invocation?.user_id ? Number(invocation.user_id) : null;
  if (!userId) return { allowed: true, workspace, user: null };
  const { User } = require("../../models/user");
  const user = await User.get({ id: userId });
  if (!user || user.suspended)
    return deny("user_inactive", "The user is not active.");
  const member = await Workspace.getWithUser(user, { id: workspace.id });
  if (!member)
    return deny(
      "not_member",
      "The user is no longer a member of the workspace."
    );
  return { allowed: true, workspace, user };
}

/**
 * The header carrying the caller's own credential for a `per_user` server.
 * @param {{header: string, scheme: string|null}|null} credentialConfig - from MCPHypervisor.getCredentialConfig
 * @param {number|null} userId
 * @param {string} serverName
 * @returns {Promise<{headers: Record<string, string>|null, missing: boolean}>}
 *   headers null when the server needs no credential; missing when it needs one
 *   the user has not configured (the call must then not be sent).
 */
async function credentialHeadersFor(credentialConfig, userId, serverName) {
  if (!credentialConfig) return { headers: null, missing: false };
  if (!userId) return { headers: null, missing: true };
  const { UserMcpCredential } = require("../../models/userMcpCredential");
  const secret = await UserMcpCredential.secretFor(userId, serverName);
  if (!secret) return { headers: null, missing: true };
  const value = credentialConfig.scheme
    ? `${credentialConfig.scheme} ${secret}`
    : secret;
  return { headers: { [credentialConfig.header]: value }, missing: false };
}

/**
 * Servers a user may hold a credential for: `per_user` servers allowed in at
 * least one workspace the user belongs to.
 * @param {object|null} user - null in single-user mode
 * @returns {Promise<string[]>}
 */
async function credentialServersFor(user) {
  const MCPCompatibilityLayer = require(".");
  const { Workspace } = require("../../models/workspace");
  const layer = new MCPCompatibilityLayer();
  const perUser = layer.mcpServerConfigs
    .map(({ name }) => name)
    .filter((name) => !!layer.getCredentialConfig(name));
  if (!perUser.length) return [];
  const workspaces = user
    ? await Workspace.whereWithUser(user)
    : await Workspace.where();
  const allowed = new Set(workspaces.flatMap(allowedMcpServersOf));
  return perUser.filter((name) => allowed.has(name));
}

module.exports = {
  isServerAllowed,
  serializeMcpAllowlist,
  checkMcpSettingsUpdate,
  authorizeToolCall,
  credentialHeadersFor,
  credentialServersFor,
};
