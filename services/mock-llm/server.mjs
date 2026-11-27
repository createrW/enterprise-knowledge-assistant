// OpenAI 兼容的 mock 模型服务（只用 Node 标准库）。
// 接口：/v1/models、/v1/chat/completions（流式与非流式、原生 tool_calls）、/v1/embeddings（float 与 base64）。
// 测试接口（需要 x-mock-token 且配置了 MOCK_TEST_TOKEN）：/__log 查看请求记录，/__faults 注入失败或延迟。
import http from "node:http";
import { pathToFileURL } from "node:url";
import { decideReply } from "./chat.mjs";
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
    apiKey: env.MOCK_API_KEY || null,
    testToken: env.MOCK_TEST_TOKEN || null,
    triggers,
    logSize: Number(env.MOCK_LOG_SIZE || 200),
  };
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const estimateTokens = (text) => Math.ceil(String(text || "").length / 4);

export function createMockServer(config = configFromEnv()) {
  const log = [];
  const faults = {
    chat: { failNext: 0, delayMs: 0, status: 500, match: null },
    embeddings: { failNext: 0, delayMs: 0, status: 500, match: null },
  };
  let seq = 0;

  function record(entry) {
    log.push({ seq: ++seq, ts: new Date().toISOString(), ...entry });
    while (log.length > config.logSize) log.shift();
  }

  // 返回 true 表示已按故障配置响应（调用方不再继续）。
  // 设置了 match 时，只对请求体中包含该文本的请求生效（例如只拖慢某份文档的嵌入，不影响检索时的查询向量化）
  async function applyFault(target, res, body = {}) {
    const f = faults[target];
    if (f.match && !JSON.stringify(body).includes(f.match)) return false;
    if (f.delayMs > 0) await sleep(f.delayMs);
    if (f.failNext > 0) {
      f.failNext -= 1;
      sendJson(res, f.status, { error: { message: `mock injected ${target} failure`, type: "server_error" } });
      return true;
    }
    return false;
  }

  function authorized(req) {
    if (!config.apiKey) return true;
    return req.headers.authorization === `Bearer ${config.apiKey}`;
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

    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const chunk = (delta, finish = null) =>
      res.write(
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      );
    if (reply.type === "text") {
      chunk({ role: "assistant", content: "" });
      for (let i = 0; i < reply.content.length; i += 16) chunk({ content: reply.content.slice(i, i + 16) });
      chunk({}, "stop");
    } else {
      chunk({ role: "assistant", tool_calls: [{ index: 0, id: reply.id, type: "function", function: { name: reply.name, arguments: "" } }] });
      for (let i = 0; i < reply.arguments.length; i += 8) {
        chunk({ tool_calls: [{ index: 0, function: { arguments: reply.arguments.slice(i, i + 8) } }] });
      }
      chunk({}, "tool_calls");
    }
    if (body.stream_options?.include_usage) {
      res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [], usage })}\n\n`);
    }
    res.write("data: [DONE]\n\n");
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
      for (const f of Object.values(faults)) Object.assign(f, { failNext: 0, delayMs: 0, status: 500, match: null });
      return sendJson(res, 200, faults);
    }
    if (method === "POST") {
      const body = await readBody(req);
      const target = body.target;
      if (!faults[target]) return sendJson(res, 400, { error: "target must be chat or embeddings" });
      for (const key of ["failNext", "delayMs", "status"]) {
        if (body[key] !== undefined) faults[target][key] = Number(body[key]);
      }
      if (body.match !== undefined) faults[target].match = body.match ? String(body.match) : null;
    }
    return sendJson(res, 200, faults);
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://mock.local");
      const path = url.pathname.replace(/^\/v1(?=\/)/, "");
      const method = req.method || "GET";

      if (path === "/health") return sendJson(res, 200, { ok: true, instance: config.instance });

      if (path === "/__log" || path === "/__faults") {
        // 未配置测试令牌时检查接口不存在；配置了但令牌不对时拒绝
        if (!config.testToken) return sendJson(res, 404, { error: "not found" });
        if (!testAuthorized(req)) return sendJson(res, 401, { error: "invalid test token" });
        if (path === "/__log") return handleLog(req, res, url);
        return await handleFaults(req, res, method);
      }

      if (!authorized(req)) return sendJson(res, 401, { error: { message: "invalid api key", type: "invalid_request_error" } });

      if (method === "GET" && path === "/models") {
        const created = Math.floor(Date.now() / 1000);
        return sendJson(res, 200, {
          object: "list",
          data: [...config.models, config.embedModel].map((id) => ({ id, object: "model", created, owned_by: `mock-${config.instance}` })),
        });
      }
      if (method === "POST" && path === "/chat/completions") return await handleChat(req, res, await readBody(req));
      if (method === "POST" && path === "/embeddings") return await handleEmbeddings(req, res, await readBody(req));
      return sendJson(res, 404, { error: { message: `no route ${method} ${url.pathname}` } });
    } catch (e) {
      return sendJson(res, 400, { error: { message: e.message, type: "invalid_request_error" } });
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
