import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";

/**
 * 当前用户自己的工具服务凭证（需要每个用户各自凭证的 MCP
 * 服务器）。凭证只可写入：服务器只会告知
 * 是否已配置。
 */
const McpCredentials = {
  /** @returns {Promise<{serverName: string, configured: boolean, updatedAt: string|null}[]|null>} 无法加载列表时为 null */
  list: async function () {
    return fetch(`${API_BASE}/mcp-credentials`, { headers: baseHeaders() })
      .then((res) => (res.ok ? res.json() : null))
      .then((res) => res?.servers ?? null)
      .catch(() => null);
  },
  /** @returns {Promise<{configured: boolean, error: string|null}>} */
  set: async function (serverName, credential) {
    return fetch(
      `${API_BASE}/mcp-credentials/${encodeURIComponent(serverName)}`,
      {
        method: "PUT",
        headers: baseHeaders(),
        body: JSON.stringify({ credential }),
      }
    )
      .then((res) => res.json())
      .catch((e) => ({ configured: false, error: e.message }));
  },
  /** @returns {Promise<{configured: boolean, error: string|null}>} */
  remove: async function (serverName) {
    return fetch(
      `${API_BASE}/mcp-credentials/${encodeURIComponent(serverName)}`,
      { method: "DELETE", headers: baseHeaders() }
    )
      .then((res) => res.json())
      .catch((e) => ({ configured: true, error: e.message }));
  },
};

export default McpCredentials;
