import { API_BASE } from "@/utils/constants";
import { baseHeaders } from "@/utils/request";

/** Audit log of the agents' MCP tool calls (own records, or everyone's for administrators). */
const ToolCallLogs = {
  /**
   * @param {{page?: number, status?: string, userId?: string|number, scope?: "mine"|null}} filters
   * @returns {Promise<{logs: object[], total: number, page: number, pageSize: number, scope?: string, error: string|null}>}
   */
  list: async function ({
    page = 1,
    status = "",
    userId = "",
    scope = null,
  } = {}) {
    const query = new URLSearchParams(
      Object.entries({ page, status, userId, scope }).filter(
        ([, value]) => value !== "" && value !== null && value !== undefined
      )
    );
    return fetch(`${API_BASE}/tool-call-logs?${query}`, {
      headers: baseHeaders(),
    })
      .then((res) =>
        res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))
      )
      .then((data) => ({ ...data, error: null }))
      .catch((e) => ({
        logs: [],
        total: 0,
        page,
        pageSize: 50,
        error: e.message,
      }));
  },
};

export default ToolCallLogs;
