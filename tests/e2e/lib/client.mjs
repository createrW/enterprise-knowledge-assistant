// e2e 测试共用的 HTTP / SSE / CLI 客户端（零依赖，在 devbox 中经 ckb-net 访问应用栈）。
// 所有断言都基于真实的 HTTP 响应、mock 模型记录到的请求和 CLI 进程输出，不 mock 被测系统。
// 每个 HTTP 请求都有截止时间（scripts/lib/http.mjs，默认 60 秒，可按调用传 timeoutMs）。
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { request, parseJsonOrText } from "../../../scripts/lib/http.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_DIR = path.resolve(HERE, "../../..");

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`缺少环境变量 ${name}：请通过 env/bin/e2e 运行`);
  return value;
}

export const BASE_URL = (process.env.CKB_BASE_URL || "http://anythingllm:3001").replace(/\/$/, "");
export const MOCK_URLS = {
  a: process.env.CKB_MOCK_A_URL || "http://mock-llm-a:8080",
  b: process.env.CKB_MOCK_B_URL || "http://mock-llm-b:8080",
  c: process.env.CKB_MOCK_C_URL || "http://mock-llm-c:8080",
};
export const MOCK_MCP_URL = process.env.CKB_MOCK_MCP_URL || "http://mock-mcp:8090";

/**
 * 应用日志（JSON 行）。devbox 中没有 docker，由 env/bin/e2e 在主机侧把应用容器的日志跟随写入
 * CKB_APP_LOG 指向的文件。
 */
const APP_LOG = process.env.CKB_APP_LOG || null;

function requireAppLog() {
  if (!APP_LOG || !existsSync(APP_LOG)) throw new Error("缺少应用日志 CKB_APP_LOG：请通过 env/bin/e2e 运行");
  return APP_LOG;
}

/** 应用日志当前的字节长度；之后追加的部分可以用 readAppLog(offset) 单独读出。 */
export function appLogOffset() {
  return statSync(requireAppLog()).size;
}

/** 应用日志中能解析为 JSON 的行，以及不能解析的行（便于发现混入的非 JSON 输出）。 */
export function readAppLog(fromOffset = 0) {
  const json = [];
  const other = [];
  for (const raw of readFileSync(requireAppLog()).subarray(fromOffset).toString("utf8").split("\n")) {
    if (!raw.trim()) continue;
    try {
      json.push(JSON.parse(raw));
    } catch {
      other.push(raw);
    }
  }
  return { json, other };
}

/** 等待应用日志中出现满足条件的行（日志经 docker 跟随写入，有短暂延迟）。 */
export async function waitForAppLog(predicate, { fromOffset = 0, timeoutMs = 15_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = readAppLog(fromOffset).json.filter(predicate);
    if (found.length) return found;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const tail = readAppLog(fromOffset).json.slice(-5).map((l) => JSON.stringify(l));
  throw new Error(`应用日志中没有找到期望的行；最后 5 行：\n${tail.join("\n")}`);
}

/** 演示用户在 mock 工单系统中的凭证（env/ckb.env）。 */
export function mcpCredentialOf(username) {
  return requireEnv(`CKB_MCP_TOKEN_${username.toUpperCase()}`);
}

/** 调用 mock 服务的检查接口（需要测试令牌）；非 2xx 一律抛错，清除故障失败不会被静默忽略。 */
async function mockInspect(label, url, { method = "GET", json } = {}) {
  const headers = { "x-mock-token": requireEnv("CKB_MOCK_TEST_TOKEN") };
  if (json !== undefined) headers["content-type"] = "application/json";
  const res = await request(url, {
    method,
    headers,
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  if (!res.ok) throw new Error(`${label} ${method} ${new URL(url).pathname} 失败：HTTP ${res.status} ${res.text.slice(0, 200)}`);
  return parseJsonOrText(res.text);
}

const mcpInspect = (path, options) => mockInspect("mock-mcp", `${MOCK_MCP_URL}${path}`, options);

/** mock MCP 收到的请求（可按工具过滤），每条含凭证指纹、对应用户与身份头。 */
export async function mcpCalls(tool = null) {
  return (await mcpInspect(`/__calls${tool ? `?tool=${encodeURIComponent(tool)}` : ""}`)).calls;
}
export const clearMcpCalls = () => mcpInspect("/__calls", { method: "DELETE" });
export const mcpComments = async () => (await mcpInspect("/__comments")).comments;
export const mcpFaults = (faults) => mcpInspect("/__faults", { method: "POST", json: faults });
export const clearMcpFaults = () => mcpInspect("/__faults", { method: "DELETE" });

/**
 * 在 mock MCP 故障生效期间执行 fn，结束时（无论成败）清除故障。
 * 故障是 mock 进程的全局状态：断言失败后若不清除，会污染之后的用例。
 */
export async function withMcpFaults(faults, fn) {
  await mcpFaults(faults);
  try {
    return await fn();
  } finally {
    await clearMcpFaults();
  }
}

export const USERS = {
  admin: { username: process.env.CKB_ADMIN_USERNAME || "admin", password: requireEnv("CKB_ADMIN_PASSWORD") },
  alice: { username: "alice", password: requireEnv("CKB_ALICE_PASSWORD"), department: "rd" },
  bob: { username: "bob", password: requireEnv("CKB_BOB_PASSWORD"), department: "finance" },
};

/** 演示文档清单（demo/docs/manifest.json），测试据此判断暗号归属，避免硬编码。 */
export const MANIFEST = JSON.parse(readFileSync(path.join(REPO_DIR, "demo/docs/manifest.json"), "utf8"));

/** 某部门已播种文档中的全部暗号。 */
export function markersOf(department) {
  return MANIFEST.documents
    .filter((d) => d.department === department && d.seed)
    .flatMap((d) => Object.keys(d.markers));
}

/** 某部门已播种文档的标题集合。 */
export function titlesOf(department) {
  return new Set(MANIFEST.documents.filter((d) => d.department === department && d.seed).map((d) => d.title));
}

/** 返回 text 中出现的、属于给定列表的暗号。 */
export function markersIn(text, markers) {
  const haystack = typeof text === "string" ? text : JSON.stringify(text);
  return markers.filter((m) => haystack.includes(m));
}

export function nonce(label = "n") {
  return `${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 调用 AnythingLLM 接口（路径不含 /api 前缀）。不对非 2xx 抛错：权限测试需要检查状态码。
 * auth: { token } 用会话 JWT，{ apiKey } 用 API key（两者都是 Bearer）。
 */
export async function api(method, route, { token, apiKey, json, form, headers = {}, timeoutMs } = {}) {
  const h = { ...headers };
  const bearer = token || apiKey;
  if (bearer) h.authorization = `Bearer ${bearer}`;
  let body;
  if (json !== undefined) {
    h["content-type"] = "application/json";
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }
  const res = await request(`${BASE_URL}/api${route}`, { method, headers: h, body, timeoutMs });
  // 不是 JSON 时保留原始文本（例如 HTML 或纯文本错误）
  return { status: res.status, data: parseJsonOrText(res.text), text: res.text, headers: res.headers };
}

/** 读取二进制响应（例如原件下载），返回 { status, body: Buffer, headers }。 */
export async function apiBinary(route, { token, apiKey, timeoutMs } = {}) {
  const bearer = token || apiKey;
  const res = await request(`${BASE_URL}/api${route}`, {
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
    as: "buffer",
    timeoutMs,
  });
  return { status: res.status, body: res.body, headers: res.headers };
}

export async function login(user) {
  const { status, data } = await api("POST", "/request-token", {
    json: { username: user.username, password: user.password },
  });
  if (status !== 200 || !data?.valid) throw new Error(`登录失败（${user.username}）：${JSON.stringify(data)}`);
  return data.token;
}

/** 解析 SSE 响应体为事件对象列表。 */
export function parseSse(text) {
  return text
    .split("\n\n")
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data:"))
    .map((block) => {
      const payload = block.replace(/^data:\s?/, "");
      try {
        return JSON.parse(payload);
      } catch {
        return { raw: payload };
      }
    });
}

/** 汇总流式聊天事件：拼接文本、取最终 sources、收集错误。 */
export function summarizeChatEvents(events) {
  let text = "";
  let sources = [];
  let error = null;
  for (const e of events) {
    if (e.type === "textResponseChunk" || e.type === "textResponse") text += e.textResponse || "";
    if (Array.isArray(e.sources) && e.sources.length) sources = e.sources;
    if (e.error) error = e.error;
  }
  return { text, sources, error, events };
}

/** Web 端流式聊天（会话 JWT）。 */
export async function webStreamChat(token, slug, message, extra = {}) {
  const res = await api("POST", `/workspace/${slug}/stream-chat`, { token, json: { message, ...extra } });
  return { status: res.status, ...summarizeChatEvents(res.status === 200 ? parseSse(res.text) : []), raw: res };
}

/** /v1 非流式聊天（API key）。 */
export async function v1Chat(apiKey, slug, message, extra = {}) {
  return api("POST", `/v1/workspace/${slug}/chat`, { apiKey, json: { message, mode: "chat", ...extra } });
}

/**
 * 管理员签发 API key，返回 { id, secret }。
 * 传入 userId 时为该用户代发（key 以该用户身份工作）；不传则归属管理员本人。
 */
export async function adminGenerateApiKey(adminToken, name, userId = null) {
  const json = userId ? { name, userId } : { name };
  const { status, data } = await api("POST", "/admin/generate-api-key", { token: adminToken, json });
  if (status !== 200 || !data?.apiKey?.secret) throw new Error(`生成 API key 失败：${status} ${JSON.stringify(data)}`);
  return { id: data.apiKey.id, secret: data.apiKey.secret };
}

/** 按用户名查用户 id（管理员会话）。 */
export async function userIdOf(adminToken, username) {
  const { data } = await api("GET", "/admin/users", { token: adminToken });
  const user = data.users.find((u) => u.username === username);
  if (!user) throw new Error(`找不到用户 ${username}`);
  return user.id;
}

/** 在管理员的聊天记录列表中按 prompt 片段查找记录（含记录归属的用户名）。 */
export async function findChatByPrompt(adminToken, fragment) {
  const { data } = await api("POST", "/system/workspace-chats", { token: adminToken, json: { offset: 0 } });
  return (data?.chats || []).find((c) => String(c.prompt).includes(fragment)) || null;
}

/** 管理员删除 API key（测试结束时清理自己创建的 key）。 */
export async function adminDeleteApiKey(adminToken, id) {
  return api("DELETE", `/admin/delete-api-key/${id}`, { token: adminToken });
}

/** 设置 mock 模型的故障注入（{ target: "chat"|"embeddings", failNext, delayMs, delayNext, status, match }）。 */
export async function mockFaults(which, faults) {
  return mockInspect(`mock-${which}`, `${MOCK_URLS[which]}/__faults`, { method: "POST", json: faults });
}

/** 清除 mock 模型的全部故障；清除失败（非 2xx）会抛错。 */
export async function clearMockFaults(which) {
  return mockInspect(`mock-${which}`, `${MOCK_URLS[which]}/__faults`, { method: "DELETE" });
}

/** 在 mock 模型故障生效期间执行 fn，结束时（无论成败）清除该实例的故障。 */
export async function withMockFaults(which, faults, fn) {
  await mockFaults(which, faults);
  try {
    return await fn();
  } finally {
    await clearMockFaults(which);
  }
}

/** 管理员创建工作区（slug 由名称生成），返回工作区对象。 */
export async function createWorkspace(adminToken, name) {
  const { status, data } = await api("POST", "/admin/workspaces/new", { token: adminToken, json: { name } });
  if (status !== 200 || !data?.workspace) throw new Error(`创建工作区失败：${status} ${JSON.stringify(data)}`);
  await api("POST", `/workspace/${data.workspace.slug}/update`, {
    token: adminToken,
    json: { chatMode: "chat", similarityThreshold: 0, topN: 4 },
  });
  return data.workspace;
}

export async function deleteWorkspace(adminToken, slug) {
  return api("DELETE", `/workspace/${slug}`, { token: adminToken });
}

/** 用管理员 key 经 /v1/document/raw-text 生成一份已解析文档（不嵌入），返回其 location（docpath）。 */
export async function createRawDocument(adminKey, title, textContent) {
  const { status, data } = await api("POST", "/v1/document/raw-text", {
    apiKey: adminKey,
    json: { textContent, metadata: { title } },
  });
  if (status !== 200 || !data?.documents?.[0]?.location)
    throw new Error(`生成文档失败：${status} ${JSON.stringify(data)}`);
  return data.documents[0].location;
}

/** 以文件上传方式加入工作区（经 collector 解析后入队嵌入），返回 { document, job }。content 可以是文本或二进制（PDF）。 */
export async function uploadAndEmbed(token, slug, filename, content) {
  const form = new FormData();
  const type = filename.toLowerCase().endsWith(".pdf") ? "application/pdf" : "text/plain";
  form.append("file", new Blob([content], { type }), filename);
  const { status, data } = await api("POST", `/workspace/${slug}/upload-and-embed`, { token, form });
  if (status !== 200 || !data?.success) throw new Error(`上传失败：${status} ${JSON.stringify(data)}`);
  return { document: data.document, job: data.job };
}

/** 上传新版本替换工作区中的活动文档（replaces 为旧版本的 docpath），返回接口响应。 */
export async function replaceDocument(token, slug, replaces, filename, text) {
  const form = new FormData();
  form.append("replaces", replaces);
  form.append("file", new Blob([text], { type: "text/plain" }), filename);
  return api("POST", `/workspace/${slug}/replace-document`, { token, form });
}

/** 轮询工作区的索引任务，直到满足条件或超时。 */
export async function waitForJob(token, slug, jobId, done = (job) => ["succeeded", "failed", "cancelled"].includes(job.status), timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const { status, data } = await api("GET", `/workspace/${slug}/index-jobs`, { token });
    if (status !== 200) throw new Error(`读取任务状态失败：HTTP ${status}`);
    last = data.jobs.find((j) => j.id === jobId) || null;
    if (last && done(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`等待任务 ${jobId} 超时，最后状态：${JSON.stringify(last)}`);
}

/** 读取 mock 模型记录的请求（需要测试令牌）。 */
export async function mockLog(which, contains, limit = 50) {
  const url = new URL(`${MOCK_URLS[which]}/__log`);
  if (contains) url.searchParams.set("contains", contains);
  url.searchParams.set("limit", String(limit));
  return (await mockInspect(`mock-${which}`, url.toString())).entries;
}

let cliChecksumVerified = false;
/** CLI 产物须与 cli/index.js.sha256 一致（KTD15）：测试用的就是记录在案的那个产物。 */
function verifyCliChecksum() {
  if (cliChecksumVerified) return;
  const expected = readFileSync(path.join(REPO_DIR, "cli/index.js.sha256"), "utf8").split(/\s+/)[0];
  const actual = createHash("sha256").update(readFileSync(path.join(REPO_DIR, "cli/dist/index.js"))).digest("hex");
  if (actual !== expected)
    throw new Error(`cli/dist/index.js 的 sha256 为 ${actual}，与 cli/index.js.sha256 记录的 ${expected} 不一致：重新运行 cli/build.sh`);
  cliChecksumVerified = true;
}

/** 运行官方 CLI（cli/dist/index.js），stdin 关闭，返回退出码与输出。 */
export function runCli(args, { apiKey, workspace, timeoutMs = 60000 } = {}) {
  verifyCliChecksum();
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, ANYTHING_LLM_BASE_URL: BASE_URL };
  if (apiKey) env.ANYTHING_LLM_API_KEY = apiKey;
  if (workspace) env.ANYTHING_LLM_DEFAULT_WORKSPACE_SLUG = workspace;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(REPO_DIR, "cli/dist/index.js"), ...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`CLI 超时：${args.join(" ")}`));
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** 前端连接 agent 会话时提供的子协议：协议名之后是会话 JWT（KTD15）；服务端只回显协议名。 */
export const agentProtocols = (token) => ["anythingllm.jwt", token];

/** 经 stream-chat 发起 @agent，返回待连接的 invocation（{ uuid, url }），不连接。 */
export async function webAgentInvocation(token, slug, message) {
  const chat = await webStreamChat(token, slug, message);
  const init = chat.events.find((e) => e.type === "agentInitWebsocketConnection");
  if (!init) throw new Error(`没有发起 agent 会话：${JSON.stringify(chat.events.slice(0, 3))}`);
  return {
    uuid: init.websocketUUID,
    url: `${BASE_URL.replace(/^http/, "ws")}/api/agent-invocation/${init.websocketUUID}`,
  };
}

/**
 * Web 端 @agent 会话：经 stream-chat 发起，拿到 websocket UUID 后连接 /api/agent-invocation/:uuid。
 * 默认像前端一样用 agentProtocols(token) 携带会话 JWT；protocols 传 null 表示不带子协议。
 * 返回会话：messages 为收到的全部消息；next(predicate) 等待游标之后第一条满足条件的消息；
 * reply(text) 发送下一轮用户输入；close() 结束会话。
 */
export async function startWebAgent(token, slug, message, { protocols = agentProtocols(token) } = {}) {
  const { url, uuid } = await webAgentInvocation(token, slug, message);
  return connectAgentSocket(url, protocols, uuid);
}

/** 连接一个 agent 会话的 WebSocket（也用于验证握手被拒绝的情况）。protocols 为 null/undefined 时不带子协议。 */
export function connectAgentSocket(url, protocols, uuid = null) {
  const socket = protocols == null ? new WebSocket(url) : new WebSocket(url, protocols);
  const messages = [];
  const listeners = new Set();
  let closed = null;
  socket.addEventListener("message", (event) => {
    let data;
    try {
      data = JSON.parse(String(event.data));
    } catch {
      data = { raw: String(event.data) };
    }
    messages.push(data);
    for (const listener of [...listeners]) listener();
  });
  socket.addEventListener("close", (event) => {
    closed = { code: event.code, reason: event.reason };
    for (const listener of [...listeners]) listener();
  });
  let cursor = 0;
  const session = {
    uuid,
    socket,
    messages,
    get closed() {
      return closed;
    },
    /** 等待游标之后第一条满足条件的消息，并把游标移到它之后。 */
    next(predicate, timeoutMs = 60_000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const index = messages.findIndex((m, i) => i >= cursor && predicate(m));
          if (index !== -1) {
            cleanup();
            cursor = index + 1;
            return resolve(messages[index]);
          }
          if (closed) {
            cleanup();
            reject(new Error(`agent 会话已关闭（${closed.code}），没有等到期望的消息：${JSON.stringify(messages.slice(cursor))}`));
          }
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error(`等待 agent 消息超时：${JSON.stringify(messages.slice(cursor))}`));
        }, timeoutMs);
        const cleanup = () => {
          clearTimeout(timer);
          listeners.delete(check);
        };
        listeners.add(check);
        check();
      });
    },
    /** 等到当前这一轮结束（服务端等待用户输入）。 */
    turnDone(timeoutMs) {
      return session.next((m) => m.type === "WAITING_ON_INPUT", timeoutMs);
    },
    reply(feedback) {
      socket.send(JSON.stringify({ type: "awaitingFeedback", feedback }));
    },
    /** 回应确认卡（toolApprovalRequest）。 */
    approve(requestId, approved = true) {
      socket.send(JSON.stringify({ type: "toolApprovalResponse", requestId, approved }));
    },
    close() {
      if (socket.readyState === WebSocket.OPEN) session.reply("exit");
      socket.close();
    },
    opened: new Promise((resolve) => {
      socket.addEventListener("open", () => resolve(true), { once: true });
      socket.addEventListener("close", () => resolve(false), { once: true });
      socket.addEventListener("error", () => resolve(false), { once: true });
    }),
    /** 连接关闭时以 { code, reason } 兑现。 */
    ended: new Promise((resolve) => {
      socket.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason }), {
        once: true,
      });
    }),
  };
  return session;
}

/** 某次工具调用的实时状态卡消息（toolCallStatus）。 */
export const isToolStatus = (tool, status) => (m) =>
  m?.type === "toolCallStatus" && m.content?.tool === tool && (!status || m.content.status === status);

/** 把 query 对象拼成查询串，跳过空值；没有参数时返回空字符串。 */
function queryString(query) {
  const params = new URLSearchParams(
    Object.entries(query).filter(([, value]) => value !== undefined && value !== null && value !== "")
  );
  return params.size ? `?${params}` : "";
}

/** 读取工具调用记录（GET /tool-call-logs），query 为 { page, status, userId, scope }。 */
export async function toolCallLogs(token, query = {}) {
  return api("GET", `/tool-call-logs${queryString(query)}`, { token });
}

/** 经开发者 API 读取工具调用记录（GET /v1/tool-call-logs），query 同上。 */
export async function v1ToolCallLogs(apiKey, query = {}) {
  return api("GET", `/v1/tool-call-logs${queryString(query)}`, { apiKey });
}

/** agent 消息中由 @agent 发给 USER 的文本（工具结果会被 mock 模型总结进去）。 */
export function agentReplies(session) {
  return session.messages
    .filter((m) => m && m.from && m.from !== "USER" && typeof m.content === "string")
    .map((m) => m.content);
}
