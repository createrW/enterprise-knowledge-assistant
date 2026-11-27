// Mock MCP 工单服务（仅用于工程测试与演示）。
// 通过 streamable HTTP（无状态）在 /mcp 暴露工具：
//   ticket_lookup   只读（readOnlyHint）：按 Authorization: Bearer <凭证> 识别调用者，只返回其本人的工单；
//   ticket_comment  非只读：仅在 MOCK_MCP_ENABLE_WRITE=1 时注册，给本人的工单追加评论（产生可检查的副作用）。
// 检查接口（需要 x-mock-token 测试令牌）：
//   GET/DELETE /__calls     每次 MCP 请求的记录：方法、工具、参数、凭证指纹（SHA-256 前缀）、透传的身份头；从不记录凭证原文
//   GET /__comments         ticket_comment 产生的副作用
//   POST/DELETE /__faults   故障注入：{ failNext, delayMs }
import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/** 每个演示用户的工单。凭证与用户的对应关系来自配置（MOCK_MCP_CREDENTIALS）。 */
export const DATASETS = {
  alice: [
    { id: "TKT-RD-1042", title: "灰度发布后告警升级未通知值班经理", status: "open", priority: "P1", updatedAt: "2026-11-25" },
    { id: "TKT-RD-1043", title: "值班交接口令季度轮换", status: "closed", priority: "P3", updatedAt: "2026-11-20" },
  ],
  bob: [
    { id: "TKT-FIN-2088", title: "差旅报销单审批超时", status: "open", priority: "P2", updatedAt: "2026-11-26" },
    { id: "TKT-FIN-2091", title: "季度预算模板字段校验", status: "open", priority: "P3", updatedAt: "2026-11-24" },
  ],
};

const IDENTITY_HEADERS = {
  userId: "x-anythingllm-user-id",
  username: "x-anythingllm-username",
  role: "x-anythingllm-user-role",
  workspaceId: "x-anythingllm-workspace-id",
  workspaceSlug: "x-anythingllm-workspace-slug",
};

export function loadConfig(env = process.env) {
  let credentials = {};
  try {
    credentials = JSON.parse(env.MOCK_MCP_CREDENTIALS || "{}");
  } catch {
    throw new Error("MOCK_MCP_CREDENTIALS 必须是 JSON 对象：{\"<凭证>\": \"<用户>\"}");
  }
  return {
    port: Number(env.PORT || 8090),
    testToken: env.MOCK_TEST_TOKEN || null,
    credentials,
    enableWrite: env.MOCK_MCP_ENABLE_WRITE === "1",
  };
}

/** 凭证指纹：SHA-256 的前 12 位十六进制，可比对、不可还原。 */
export function fingerprint(credential) {
  return credential ? crypto.createHash("sha256").update(credential).digest("hex").slice(0, 12) : null;
}

function bearer(headers = {}) {
  const value = headers.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(value);
  return match ? match[1].trim() : null;
}

const toolError = (text) => ({ isError: true, content: [{ type: "text", text }] });
const toolResult = (data) => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });

export function createMockMcp(config = loadConfig()) {
  const calls = [];
  const comments = [];
  const faults = { failNext: 0, delayMs: 0 };
  let seq = 0;

  const tools = [
    {
      name: "ticket_lookup",
      description: "查询当前凭证持有者本人的工单（只读）。可按状态过滤或按关键词搜索标题。",
      inputSchema: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["open", "closed", "all"], description: "工单状态，默认 all" },
          keyword: { type: "string", description: "按标题关键词过滤" },
        },
      },
      annotations: { title: "工单查询", readOnlyHint: true },
    },
  ];
  if (config.enableWrite)
    tools.push({
      name: "ticket_comment",
      description: "给当前凭证持有者本人的一张工单追加评论（会修改工单系统中的数据）。",
      inputSchema: {
        type: "object",
        properties: {
          ticketId: { type: "string", description: "工单编号" },
          comment: { type: "string", description: "评论内容" },
        },
        required: ["ticketId", "comment"],
      },
      annotations: { title: "工单评论", readOnlyHint: false, destructiveHint: false },
    });

  function record(method, extra, params = {}) {
    const headers = extra?.requestInfo?.headers || {};
    const credential = bearer(headers);
    const entry = {
      seq: ++seq,
      ts: new Date().toISOString(),
      method,
      tool: params.name ?? null,
      arguments: params.arguments ?? null,
      credentialFingerprint: fingerprint(credential),
      holder: credential ? config.credentials[credential] ?? null : null,
      identity: Object.fromEntries(
        Object.entries(IDENTITY_HEADERS)
          .map(([key, header]) => [key, headers[header] ?? null])
          .filter(([, value]) => value !== null)
      ),
    };
    calls.push(entry);
    return { entry, credential };
  }

  async function callTool(params, extra) {
    const { entry, credential } = record("tools/call", extra, params);
    if (faults.delayMs) await new Promise((resolve) => setTimeout(resolve, faults.delayMs));
    if (faults.failNext > 0) {
      faults.failNext -= 1;
      entry.isError = true;
      return toolError("工单系统暂时不可用（mock 注入的故障）。");
    }
    const holder = credential ? config.credentials[credential] : null;
    if (!holder || !DATASETS[holder]) {
      entry.isError = true;
      return toolError("未授权：缺少或无效的工单系统凭证。");
    }
    const tickets = DATASETS[holder];
    const args = params.arguments || {};

    if (params.name === "ticket_lookup") {
      const status = args.status && args.status !== "all" ? args.status : null;
      const keyword = typeof args.keyword === "string" ? args.keyword.trim() : "";
      const found = tickets.filter(
        (t) => (!status || t.status === status) && (!keyword || t.title.includes(keyword))
      );
      return toolResult({ owner: holder, count: found.length, tickets: found });
    }

    if (params.name === "ticket_comment" && config.enableWrite) {
      const ticket = tickets.find((t) => t.id === args.ticketId);
      if (!ticket) {
        entry.isError = true;
        return toolError(`找不到你的工单 ${args.ticketId}。`);
      }
      const comment = { ticketId: ticket.id, author: holder, comment: String(args.comment ?? ""), at: new Date().toISOString() };
      comments.push(comment);
      return toolResult({ ok: true, ...comment });
    }

    entry.isError = true;
    return toolError(`未知工具：${params.name}`);
  }

  function isAuthorizedTest(req) {
    return !!config.testToken && req.headers["x-mock-token"] === config.testToken;
  }

  function sendJson(res, status, body) {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }

  async function readBody(req) {
    let body = "";
    for await (const chunk of req) body += chunk;
    return body;
  }

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    try {
      if (url.pathname === "/healthz") return sendJson(res, 200, { ok: true });

      if (url.pathname.startsWith("/__")) {
        if (!isAuthorizedTest(req)) return sendJson(res, 401, { error: "test token required" });
        if (url.pathname === "/__calls" && req.method === "GET") {
          const tool = url.searchParams.get("tool");
          return sendJson(res, 200, { calls: tool ? calls.filter((c) => c.tool === tool) : calls });
        }
        if (url.pathname === "/__calls" && req.method === "DELETE") {
          calls.length = 0;
          comments.length = 0;
          return sendJson(res, 200, { ok: true });
        }
        if (url.pathname === "/__comments" && req.method === "GET") return sendJson(res, 200, { comments });
        if (url.pathname === "/__faults" && req.method === "POST") {
          const body = JSON.parse((await readBody(req)) || "{}");
          faults.failNext = Number(body.failNext || 0);
          faults.delayMs = Number(body.delayMs || 0);
          return sendJson(res, 200, { faults });
        }
        if (url.pathname === "/__faults" && req.method === "DELETE") {
          faults.failNext = 0;
          faults.delayMs = 0;
          return sendJson(res, 200, { faults });
        }
        return sendJson(res, 404, { error: "not found" });
      }

      if (url.pathname !== "/mcp") return sendJson(res, 404, { error: "not found" });
      // 无状态 streamable HTTP：每个请求一个新的 Server 与 transport，不保留会话。
      if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
      const body = await readBody(req);
      const mcpServer = new Server({ name: "ckb-mock-tickets", version: "0.1.0" }, { capabilities: { tools: {} } });
      mcpServer.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
        record("tools/list", extra, request.params);
        return { tools };
      });
      mcpServer.setRequestHandler(CallToolRequestSchema, async (request, extra) => callTool(request.params, extra));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => transport.close());
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: error.message });
    }
  });

  return { httpServer, calls, comments, faults, config };
}

// 直接运行时启动服务；被测试导入时不启动。
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  const { httpServer } = createMockMcp(config);
  httpServer.listen(config.port, () => {
    console.log(
      `[mock-mcp] listening on :${config.port}, ${Object.keys(config.credentials).length} credential(s), write tool ${config.enableWrite ? "on" : "off"}`
    );
  });
}
