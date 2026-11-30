import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";

/**
 * 读取写操作的结果。网关错误（502/504 的 HTML 页面）不是 JSON：返回 unavailable，
 * 由界面显示“服务暂不可用”，而不是 JSON 解析报错（U7）。
 * @param {Response} res
 * @param {boolean} configuredOnFailure - 失败时假定的配置状态
 */
async function writeResult(res, configuredOnFailure) {
  const data = await res.json().catch(() => null);
  if (data && typeof data === "object") return data;
  return { configured: configuredOnFailure, error: null, unavailable: true };
}

/**
 * 当前用户自己的工具服务凭证（需要每个用户各自凭证的 MCP
 * 服务器）。凭证只可写入：服务器只会告知
 * 是否已配置。
 */
const McpCredentials = {
  /** @returns {Promise<{serverName: string, configured: boolean, needsReconfirm: boolean, updatedAt: string|null, unavailable: boolean}[]|null>} 无法加载列表时为 null；unavailable 为 true 表示该服务的 MCP 配置此刻不可用（N3），与写操作响应里同名字段来源不同，不要混用 */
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
      .then((res) => writeResult(res, false))
      .catch(() => ({ configured: false, error: null, unavailable: true }));
  },
  /** @returns {Promise<{configured: boolean, error: string|null}>} */
  remove: async function (serverName) {
    return fetch(
      `${API_BASE}/mcp-credentials/${encodeURIComponent(serverName)}`,
      { method: "DELETE", headers: baseHeaders() }
    )
      .then((res) => writeResult(res, true))
      .catch(() => ({ configured: true, error: null, unavailable: true }));
  },
};

export default McpCredentials;
