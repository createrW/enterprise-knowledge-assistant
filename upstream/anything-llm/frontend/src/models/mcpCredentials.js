import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";

/**
 * The current user's own credentials for tool services (MCP servers that take a
 * per-user credential). Credentials are write-only: the server only ever says
 * whether one is configured.
 */
const McpCredentials = {
  /** @returns {Promise<{serverName: string, configured: boolean, updatedAt: string|null}[]|null>} null when the list could not be loaded */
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
