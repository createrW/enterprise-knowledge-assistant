import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";

/**
 * The signed-in user's own developer API keys (multi-user mode only).
 * A key always acts as the user that owns it.
 */
const ApiKeys = {
  mine: async function () {
    return fetch(`${API_BASE}/user/api-keys`, {
      method: "GET",
      headers: baseHeaders(),
    })
      .then((res) => {
        if (!res.ok) throw new Error(res.statusText || "Error listing keys.");
        return res.json();
      })
      .catch((e) => {
        console.error(e);
        return { apiKeys: [], error: e.message };
      });
  },
  /**
   * @param {{name?: string}} data
   * @returns {Promise<{apiKey: object|null, error: string|null}>} the secret is only in this response
   */
  create: async function (data = {}) {
    return fetch(`${API_BASE}/user/api-keys/new`, {
      method: "POST",
      headers: baseHeaders(),
      body: JSON.stringify(data),
    })
      .then((res) => res.json())
      .catch((e) => {
        console.error(e);
        return { apiKey: null, error: e.message };
      });
  },
  revoke: async function (apiKeyId) {
    return fetch(`${API_BASE}/user/api-keys/${apiKeyId}`, {
      method: "DELETE",
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .catch((e) => {
        console.error(e);
        return { success: false, error: e.message };
      });
  },
};

export default ApiKeys;
