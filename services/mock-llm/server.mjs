// OpenAI 兼容的 mock 模型服务（只用 Node 标准库）。
// 接口：/v1/models、/v1/chat/completions（流式与非流式、原生 tool_calls）、/v1/embeddings（float 与 base64）。
// 测试接口（需要 x-mock-token 且配置了 MOCK_TEST_TOKEN）：/__log 查看请求记录，/__faults 注入失败或延迟。
// 请求体上限 MOCK_MAX_BODY_BYTES（默认 10 MiB），超过返回 413；请求记录保留最近 MOCK_LOG_SIZE 条。
import http from "node:http";
import { pathToFileURL } from "node:url";
import { decideReply, normalizeAnthropicBody } from "./chat.mjs";
import { embedText, toBase64 } from "./embeddings.mjs";

const DEFAULT_TRIGGERS = {
  工单: "ticket_lookup",
  ticket: "ticket_lookup",
  评论: "ticket_comment",
  comment: "ticket_comment",
};

export function configFromEnv(env = process.env) {
  let triggers = DEFAULT_TRIGGERS;
  if (env.MOCK_TOOL_TRIGGERS) triggers = JSON.parse(env.MOCK_TOOL_TRIGGERS);
  return {
    instance: env.MOCK_INSTANCE || "llm",
    models: (env.MOCK_MODELS || "mock-model").split(",").map((m) => m.trim()).filter(Boolean),
    embedModel: env.MOCK_EMBED_MODEL || "ckb-embed",
    embedDim: Number(env.MOCK_EMBED_DIM || 384),
    style: env.MOCK_STYLE || "echo",
    apiKey: env.MOCK_API_KEY || null,
    testToken: env.MOCK_TEST_TOKEN || null,
    triggers,
    logSize: Number(env.MOCK_LOG_SIZE || 200),
    maxBodyBytes: Number(env.MOCK_MAX_BODY_BYTES || 10 * 1024 * 1024),
  };
}

/** 带 HTTP 状态码的错误：由请求处理的最外层按状态码响应。 */
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/**
 * 读取 JSON 请求体。先收集原始字节、最后整体解码：逐块转成字符串会把跨块边界的多字节字符
 * （中文）拆坏。超过上限时继续读完但丢弃内容，保证客户端能收到 413，而不是连接被重置。
 */
export function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > maxBytes) return reject(new HttpError(413, `request body exceeds ${maxBytes} bytes`));
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new HttpError(400, `invalid JSON body: ${e.message}`));
      }
    });
    req.on("error", reject);
  });
}

/**
 * 校验故障注入参数：都必须是非负整数；status 限 400-599，delayMs 不超过 10 分钟。
 * 返回要写入的字段；任何一项不合法时整体拒绝，不做部分更新。
 */
function parseFaultUpdate(body) {
  const update = {};
  for (const key of ["failNext", "delayMs", "delayNext", "status"]) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    if (!Number.isInteger(value) || value < 0) throw new HttpError(400, `${key} must be a non-negative integer`);
    if (key === "status" && (value < 400 || value > 599)) throw new HttpError(400, "status must be within 400-599");
    if (key === "delayMs" && value > 600_000) throw new HttpError(400, "delayMs must not exceed 600000");
    update[key] = value;
  }
  // 只改延迟时长而不给次数：延迟持续到清除，不沿用上一次设置的剩余次数
  if (update.delayMs !== undefined && update.delayNext === undefined) update.delayNext = 0;
  if (body.match !== undefined) update.match = body.match ? String(body.match) : null;
  return update;
}

const cleanLatency = () => ({ ttftMs: 0, ttftJitterMs: 0, chunkIntervalMs: 0, chunks: 0 });

/**
 * 校验模拟流式延迟参数：均为非负整数，非法时整体拒绝（400）。
 */
function parseLatencyUpdate(body) {
  const limits = { ttftMs: 600_000, ttftJitterMs: 600_000, chunkIntervalMs: 60_000, chunks: 500 };
  const update = {};
  for (const [key, max] of Object.entries(limits)) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    if (!Number.isInteger(value) || value < 0) throw new HttpError(400, `${key} must be a non-negative integer`);
    if (value > max) throw new HttpError(400, `${key} must not exceed ${max}`);
    update[key] = value;
  }
  return update;
}

function splitTextChunks(text, defaultStep, targetChunks) {
  if (!text) return [""];
  if (!targetChunks || targetChunks <= 0) {
    const out = [];
    for (let i = 0; i < text.length; i += defaultStep) out.push(text.slice(i, i + defaultStep));
    return out;
  }
  const count = Math.min(text.length, targetChunks);
  const out = [];
  for (let i = 0; i < count; i++) {
    const start = Math.floor((i * text.length) / count);
    const end = Math.floor(((i + 1) * text.length) / count);
    out.push(text.slice(start, end));
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const estimateTokens = (text) => Math.ceil(String(text || "").length / 4);

export function createMockServer(config = configFromEnv()) {
  const log = [];
  const maxBodyBytes = config.maxBodyBytes ?? 10 * 1024 * 1024;
  // delayNext > 0：只延迟接下来这么多次请求，用完自动停止；0：延迟持续到清除
  const cleanFault = () => ({ failNext: 0, delayMs: 0, delayNext: 0, status: 500, match: null });
  const faults = { chat: cleanFault(), embeddings: cleanFault() };
  const latency = cleanLatency();
  const readBody = (req) => readJsonBody(req, maxBodyBytes);
  let seq = 0;

  async function waitTtft() {
    const { ttftMs, ttftJitterMs } = latency;
    if (ttftMs <= 0 && ttftJitterMs <= 0) return;
    const delta = ttftJitterMs > 0 ? Math.round((Math.random() * 2 - 1) * ttftJitterMs) : 0;
    const ms = Math.max(0, ttftMs + delta);
    if (ms > 0) await sleep(ms);
  }

  async function emitPacedChunks(items, writeFn) {
    for (let i = 0; i < items.length; i++) {
      if (i > 0 && latency.chunkIntervalMs > 0) await sleep(latency.chunkIntervalMs);
      writeFn(items[i]);
    }
  }

  function record(entry) {
    log.push({ seq: ++seq, ts: new Date().toISOString(), ...entry });
    while (log.length > config.logSize) log.shift();
  }

  // 返回 true 表示已按故障配置响应（调用方不再继续）。
  // 设置了 match 时，只对请求体中包含该文本的请求生效（例如只拖慢某份文档的嵌入，不影响检索时的查询向量化）
  async function applyFault(target, res, body = {}) {
    const f = faults[target];
    if (f.match && !JSON.stringify(body).includes(f.match)) return false;
    if (f.delayMs > 0) {
      const ms = f.delayMs;
      // 先扣次数再等待：并发请求各自消耗一次
      if (f.delayNext > 0 && --f.delayNext === 0) f.delayMs = 0;
      await sleep(ms);
    }
    if (f.failNext > 0) {
      f.failNext -= 1;
      sendJson(res, f.status, { error: { message: `mock injected ${target} failure`, type: "server_error" } });
      return true;
    }
    return false;
  }

  function authorized(req) {
    if (!config.apiKey) return true;
    return (
      req.headers.authorization === `Bearer ${config.apiKey}` ||
      req.headers["x-api-key"] === config.apiKey
    );
  }

  function testAuthorized(req) {
    return req.headers["x-mock-token"] === config.testToken;
  }

  async function handleChat(req, res, body) {
    const model = body.model;
    record({
      kind: "chat",
      model,
      stream: !!body.stream,
      messages: body.messages || [],
      tools: (body.tools || []).map((t) => t?.function?.name),
    });
    if (!config.models.includes(model)) {
      return sendJson(res, 404, {
        error: { message: `model ${model} not found on ${config.instance}`, type: "invalid_request_error", code: "model_not_found" },
      });
    }
    if (await applyFault("chat", res, body)) return;

    const reply = decideReply(body, config);
    const id = `chatcmpl-${config.instance}-${seq}`;
    const created = Math.floor(Date.now() / 1000);
    const promptTokens = estimateTokens(JSON.stringify(body.messages || []));
    const completionText = reply.type === "text" ? reply.content : reply.arguments;
    const usage = {
      prompt_tokens: promptTokens,
      completion_tokens: estimateTokens(completionText),
      total_tokens: promptTokens + estimateTokens(completionText),
    };

    if (!body.stream) {
      await waitTtft();
      const message =
        reply.type === "text"
          ? { role: "assistant", content: reply.content }
          : {
              role: "assistant",
              content: null,
              tool_calls: [{ id: reply.id, type: "function", function: { name: reply.name, arguments: reply.arguments } }],
            };
      return sendJson(res, 200, {
        id,
        object: "chat.completion",
        created,
        model,
        choices: [{ index: 0, message, finish_reason: reply.type === "text" ? "stop" : "tool_calls" }],
        usage,
      });
    }

    await waitTtft();
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const chunk = (delta, finish = null) =>
      res.write(
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      );
    if (reply.type === "text") {
      chunk({ role: "assistant", content: "" });
      const pieces = splitTextChunks(reply.content, 16, latency.chunks);
      await emitPacedChunks(pieces, (part) => chunk({ content: part }));
      chunk({}, "stop");
    } else {
      chunk({ role: "assistant", tool_calls: [{ index: 0, id: reply.id, type: "function", function: { name: reply.name, arguments: "" } }] });
      const pieces = splitTextChunks(reply.arguments, 8, latency.chunks);
      await emitPacedChunks(pieces, (part) => chunk({ tool_calls: [{ index: 0, function: { arguments: part } }] }));
      chunk({}, "tool_calls");
    }
    if (body.stream_options?.include_usage) {
      res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [], usage })}\n\n`);
    }
    res.write("data: [DONE]\n\n");
    res.end();
  }

  function isAnthropicRequest(req) {
    return Boolean(
      req.headers["anthropic-version"] ||
        req.headers["x-api-key"] ||
        config.instance === "claude"
    );
  }

  function anthropicModelInfo(id) {
    return {
      type: "model",
      id,
      display_name: id,
      created_at: "2025-01-01T00:00:00Z",
      max_tokens: 8192,
      max_input_tokens: 200000,
    };
  }

  async function handleAnthropicMessages(req, res, rawBody) {
    const body = normalizeAnthropicBody(rawBody);
    const model = body.model;
    record({
      kind: "chat",
      protocol: "anthropic",
      model,
      stream: !!body.stream,
      messages: body.messages || [],
      tools: (body.tools || []).map((t) => t?.function?.name),
    });
    if (!config.models.includes(model)) {
      return sendJson(res, 404, {
        type: "error",
        error: {
          type: "not_found_error",
          message: `model ${model} not found on ${config.instance}`,
        },
      });
    }
    if (await applyFault("chat", res, body)) return;

    const reply = decideReply(body, config);
    const id = `msg_${config.instance}_${seq}`;
    const inputTokens = estimateTokens(JSON.stringify(body.messages || []));
    const completionText = reply.type === "text" ? reply.content : reply.arguments;
    const outputTokens = estimateTokens(completionText);
    const stopReason = reply.type === "text" ? "end_turn" : "tool_use";

    if (!body.stream) {
      await waitTtft();
      const content =
        reply.type === "text"
          ? [{ type: "text", text: reply.content }]
          : [
              {
                type: "tool_use",
                id: reply.id,
                name: reply.name,
                input: JSON.parse(reply.arguments),
              },
            ];
      return sendJson(res, 200, {
        id,
        type: "message",
        role: "assistant",
        model,
        content,
        stop_reason: stopReason,
        stop_sequence: null,
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
      });
    }

    await waitTtft();
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const emit = (event, payload) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };
    emit("message_start", {
      type: "message_start",
      message: {
        id,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: inputTokens, output_tokens: 0 },
      },
    });
    if (reply.type === "text") {
      emit("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      });
      const pieces = splitTextChunks(reply.content, 16, latency.chunks);
      await emitPacedChunks(pieces, (part) =>
        emit("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: part },
        })
      );
    } else {
      emit("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: reply.id, name: reply.name, input: {} },
      });
      const pieces = splitTextChunks(reply.arguments, 8, latency.chunks);
      await emitPacedChunks(pieces, (part) =>
        emit("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "input_json_delta",
            partial_json: part,
          },
        })
      );
    }
    emit("content_block_stop", { type: "content_block_stop", index: 0 });
    emit("message_delta", {
      type: "message_delta",
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: outputTokens },
    });
    emit("message_stop", { type: "message_stop" });
    res.end();
  }

  async function handleEmbeddings(req, res, body) {
    const inputs = Array.isArray(body.input) ? body.input : [body.input ?? ""];
    record({ kind: "embeddings", model: body.model, input: inputs });
    if (await applyFault("embeddings", res, body)) return;
    const base64 = body.encoding_format === "base64";
    const data = inputs.map((text, index) => {
      const vec = embedText(String(text), config.embedDim);
      return { object: "embedding", index, embedding: base64 ? toBase64(vec) : vec };
    });
    const tokens = inputs.reduce((acc, t) => acc + estimateTokens(t), 0);
    return sendJson(res, 200, {
      object: "list",
      data,
      model: body.model || config.embedModel,
      usage: { prompt_tokens: tokens, total_tokens: tokens },
    });
  }

  function handleLog(req, res, url) {
    const contains = url.searchParams.get("contains");
    const limit = Number(url.searchParams.get("limit") || 50);
    const entries = contains ? log.filter((e) => JSON.stringify(e).includes(contains)) : log;
    return sendJson(res, 200, { instance: config.instance, entries: entries.slice(-limit) });
  }

  async function handleFaults(req, res, method) {
    if (method === "DELETE") {
      for (const f of Object.values(faults)) Object.assign(f, cleanFault());
      return sendJson(res, 200, faults);
    }
    if (method === "POST") {
      const body = await readBody(req);
      const target = body.target;
      if (!faults[target]) return sendJson(res, 400, { error: "target must be chat or embeddings" });
      Object.assign(faults[target], parseFaultUpdate(body));
      return sendJson(res, 200, faults);
    }
    if (method === "GET") return sendJson(res, 200, faults);
    return sendJson(res, 405, { error: "method not allowed" });
  }

  async function handleLatency(req, res, method) {
    if (method === "DELETE") {
      Object.assign(latency, cleanLatency());
      return sendJson(res, 200, latency);
    }
    if (method === "POST") {
      const body = await readBody(req);
      Object.assign(latency, parseLatencyUpdate(body));
      return sendJson(res, 200, latency);
    }
    if (method === "GET") return sendJson(res, 200, latency);
    return sendJson(res, 405, { error: "method not allowed" });
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://mock.local");
      const path = url.pathname.replace(/^\/v1(?=\/)/, "");
      const method = req.method || "GET";

      if (path === "/health") return sendJson(res, 200, { ok: true, instance: config.instance });

      if (path === "/__log" || path === "/__faults" || path === "/__latency") {
        // 未配置测试令牌时检查接口不存在；配置了但令牌不对时拒绝
        if (!config.testToken) return sendJson(res, 404, { error: "not found" });
        if (!testAuthorized(req)) return sendJson(res, 401, { error: "invalid test token" });
        if (path === "/__log") return handleLog(req, res, url);
        if (path === "/__latency") return await handleLatency(req, res, method);
        return await handleFaults(req, res, method);
      }

      if (!authorized(req)) return sendJson(res, 401, { error: { message: "invalid api key", type: "invalid_request_error" } });

      if (method === "GET" && path === "/models") {
        if (isAnthropicRequest(req)) {
          return sendJson(res, 200, {
            data: config.models.map(anthropicModelInfo),
            first_id: config.models[0] || null,
            has_more: false,
            last_id: config.models.at(-1) || null,
          });
        }
        const created = Math.floor(Date.now() / 1000);
        return sendJson(res, 200, {
          object: "list",
          data: [...config.models, config.embedModel].map((id) => ({ id, object: "model", created, owned_by: `mock-${config.instance}` })),
        });
      }
      if (method === "GET" && path.startsWith("/models/")) {
        const modelId = decodeURIComponent(path.slice("/models/".length));
        if (!config.models.includes(modelId)) {
          return sendJson(res, 404, {
            type: "error",
            error: { type: "not_found_error", message: `model ${modelId} not found` },
          });
        }
        return sendJson(res, 200, anthropicModelInfo(modelId));
      }
      if (method === "POST" && path === "/chat/completions") return await handleChat(req, res, await readBody(req));
      if (method === "POST" && path === "/messages") return await handleAnthropicMessages(req, res, await readBody(req));
      if (method === "POST" && path === "/embeddings") return await handleEmbeddings(req, res, await readBody(req));
      return sendJson(res, 404, { error: { message: `no route ${method} ${url.pathname}` } });
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 400;
      const type = status === 413 ? "request_too_large" : "invalid_request_error";
      if (res.headersSent) return res.end();
      return sendJson(res, status, { error: { message: e.message, type } });
    }
  });
}

// 作为入口运行时监听端口
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const config = configFromEnv();
  const port = Number(process.env.MOCK_PORT || 8080);
  createMockServer(config).listen(port, "0.0.0.0", () => {
    console.log(`[mock-llm:${config.instance}] listening on :${port} models=${config.models.join(",")}`);
  });
}
