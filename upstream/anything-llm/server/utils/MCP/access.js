const { safeJsonParse } = require("../http");

/**
 * 谁可以使用哪个 MCP server，以及使用哪份凭证（KTD10）。
 * - 工作区（部门）在 `allowedMcpServers` 中列出其成员可使用的 MCP server；
 *   没有列表则一个也不能用。
 * - `per_user` 凭证模式的 server 使用调用者本人的凭证。
 */

/** @returns {string[]} 工作区可使用的 MCP server 名称 */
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

/** 规范化后用于存储的 MCP 白名单（JSON 文本，为空时为 null）。 */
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
 * 校验工作区更新中的 MCP 白名单：必须是已配置的 MCP server 名称列表，
 * 且只有管理员可以修改。表单每次保存都会提交所有字段，
 * 因此与已存储内容相同的列表不算修改。
 * @param {object} workspace - 当前工作区记录（创建时为 {}）
 * @param {object} updates - 请求体
 * @param {{isAdmin: boolean}} actor
 * @returns {{status: number, code: string, params?: object, error: string}|null} 允许继续更新时为 null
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
 * 每次 tool call 都重新校验调用者能否在其工作区使用该 server
 * （成员关系和白名单在会话期间可能变化）。
 * @param {{workspace_id?: number, workspace?: {id: number}, user_id?: number|null}} invocation
 * @param {string} serverName
 * @returns {Promise<{allowed: true, workspace: object, user: object|null} | {allowed: false, code: string, reason: string}>}
 *   `code` 标明原因，供客户端按用户语言展示。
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
 * 携带调用者本人凭证的 header，用于 `per_user` server。
 * @param {{header: string, scheme: string|null}|null} credentialConfig - 来自 MCPHypervisor.toolPolicy
 * @param {number|null} userId
 * @param {string} serverName
 * @param {{urlHash: string|null, notBefore: Date|null}} binding - 将要发出请求的地址指纹，
 *   与 server 地址变更的时间；两项必须显式传入（见 UserMcpCredential.resolveForUse）
 * @returns {Promise<{headers: Record<string, string>|null, missing: boolean, needsReconfirm?: boolean}>}
 *   server 不需要凭证时 headers 为 null；需要凭证但用户尚未配置，或凭证不是给这个地址确认的时
 *   missing 为 true（此时不得发送该调用），后一种情况 needsReconfirm 为 true。
 */
async function credentialHeadersFor(
  credentialConfig,
  userId,
  serverName,
  { urlHash, notBefore } = {}
) {
  if (!credentialConfig) return { headers: null, missing: false };
  if (!userId) return { headers: null, missing: true };
  const { UserMcpCredential } = require("../../models/userMcpCredential");
  const { state, secret } = await UserMcpCredential.resolveForUse(
    userId,
    serverName,
    { urlHash, notBefore }
  );
  if (state !== "valid")
    return {
      headers: null,
      missing: true,
      needsReconfirm: state === "needs_reconfirm",
    };
  const value = credentialConfig.scheme
    ? `${credentialConfig.scheme} ${secret}`
    : secret;
  return { headers: { [credentialConfig.header]: value }, missing: false };
}

/**
 * 用户可持有凭证的 server：在用户所属的至少一个工作区中被允许的 `per_user` server。
 * @param {object|null} user - 单用户模式下为 null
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
