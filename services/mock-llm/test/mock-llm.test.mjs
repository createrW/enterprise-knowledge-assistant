// mock-llm 行为测试：用真实 HTTP 请求打到进程内启动的服务上（不 mock 服务本身）。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createMockServer, configFromEnv } from "../server.mjs";
import { cosine } from "../embeddings.mjs";

const TOKEN = "unit-test-token";
let server;
let base;

before(async () => {
  const config = configFromEnv({
    MOCK_INSTANCE: "alpha",
    MOCK_MODELS: "ckb-alpha,ckb-alpha-lite",
    MOCK_TEST_TOKEN: TOKEN,
  });
  server = createMockServer(config);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const post = (path, body, headers = {}) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const testHeaders = { "x-mock-token": TOKEN };

async function readSse(res) {
  const text = await res.text();
  const events = text.split("\n\n").filter(Boolean).map((e) => e.replace(/^data: /, ""));
  return events;
}

const ragMessages = (question) => [
  { role: "system", content: "你是助手。Context:\n[CONTEXT 0]: 研发值班手册，暗号 RD-7731。\n[CONTEXT 1]: 接口规范 RDV2-2002" },
  { role: "user", content: question },
];

test("/v1/models 列出配置的聊天模型与嵌入模型", async () => {
  const res = await fetch(`${base}/v1/models`);
  assert.equal(res.status, 200);
  const ids = (await res.json()).data.map((m) => m.id);
  assert.deepEqual(ids, ["ckb-alpha", "ckb-alpha-lite", "ckb-embed"]);
});

test("非流式聊天：回答确定，并列出上下文中出现的暗号", async () => {
  const body = { model: "ckb-alpha", messages: ragMessages("值班暗号是什么？") };
  const a = await (await post("/v1/chat/completions", body)).json();
  const b = await (await post("/v1/chat/completions", body)).json();
  const content = a.choices[0].message.content;
  assert.equal(content, b.choices[0].message.content);
  assert.match(content, /RD-7731/);
  assert.match(content, /RDV2-2002/);
  assert.match(content, /值班暗号是什么/);
  assert.equal(a.choices[0].finish_reason, "stop");
});

test("问题本身里的暗号不算作上下文标记", async () => {
  const body = { model: "ckb-alpha", messages: [{ role: "user", content: "FIN-4402 是什么？" }] };
  const content = (await (await post("/v1/chat/completions", body)).json()).choices[0].message.content;
  assert.match(content, /上下文中没有可引用的标记/);
});

test("流式聊天：SSE 分块拼接后与非流式内容一致，并以 [DONE] 结束", async () => {
  const messages = ragMessages("流式测试");
  const plain = (await (await post("/v1/chat/completions", { model: "ckb-alpha", messages })).json()).choices[0].message.content;
  const res = await post("/v1/chat/completions", { model: "ckb-alpha", messages, stream: true, stream_options: { include_usage: true } });
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const events = await readSse(res);
  assert.equal(events.at(-1), "[DONE]");
  const chunks = events.slice(0, -1).map((e) => JSON.parse(e));
  const joined = chunks.map((c) => c.choices[0]?.delta?.content || "").join("");
  assert.equal(joined, plain);
  assert.ok(chunks.some((c) => c.usage && c.choices.length === 0), "include_usage 时应返回 usage 块");
  assert.equal(chunks.filter((c) => c.choices[0]?.finish_reason === "stop").length, 1);
});

test("未知模型返回 404，便于发现路由配置错误", async () => {
  const res = await post("/v1/chat/completions", { model: "ckb-beta", messages: [{ role: "user", content: "hi" }] });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "model_not_found");
});

test("嵌入：确定、保持批量顺序、维度固定，共享词语的文本更相似", async () => {
  const input = ["研发部值班手册 RD-7731", "研发部值班安排", "财务报销制度说明"];
  const a = await (await post("/v1/embeddings", { model: "ckb-embed", input })).json();
  const b = await (await post("/v1/embeddings", { model: "ckb-embed", input })).json();
  assert.deepEqual(a.data.map((d) => d.index), [0, 1, 2]);
  assert.deepEqual(a.data[0].embedding, b.data[0].embedding);
  for (const d of a.data) assert.equal(d.embedding.length, 384);
  const [v0, v1, v2] = a.data.map((d) => d.embedding);
  assert.ok(cosine(v0, v1) > cosine(v0, v2), "共享“研发部值班”的文本应更相似");
});

test("嵌入：base64 编码与 float 结果一致（openai-node 默认请求 base64）", async () => {
  const input = "接口规范 RDV2-2002";
  const f = (await (await post("/v1/embeddings", { model: "ckb-embed", input })).json()).data[0].embedding;
  const b64 = (await (await post("/v1/embeddings", { model: "ckb-embed", input, encoding_format: "base64" })).json()).data[0].embedding;
  // Buffer 可能来自共享内存池：必须按 byteOffset 与长度取视图，不能直接用整个 .buffer
  const buf = Buffer.from(b64, "base64");
  const decoded = Array.from(new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4));
  assert.equal(decoded.length, f.length);
  decoded.forEach((v, i) => assert.ok(Math.abs(v - f[i]) < 1e-6));
});

test("故障注入：failNext=2 时前两次嵌入失败，第三次成功；delayMs 生效", async () => {
  await post("/__faults", { target: "embeddings", failNext: 2 }, testHeaders);
  const s1 = (await post("/v1/embeddings", { model: "ckb-embed", input: "x" })).status;
  const s2 = (await post("/v1/embeddings", { model: "ckb-embed", input: "x" })).status;
  const s3 = (await post("/v1/embeddings", { model: "ckb-embed", input: "x" })).status;
  assert.deepEqual([s1, s2, s3], [500, 500, 200]);

  await post("/__faults", { target: "embeddings", delayMs: 150 }, testHeaders);
  const t0 = Date.now();
  await post("/v1/embeddings", { model: "ckb-embed", input: "x" });
  assert.ok(Date.now() - t0 >= 140, "延迟应生效");
  await fetch(`${base}/__faults`, { method: "DELETE", headers: testHeaders });
});

test("请求记录：可按 nonce 查到完整 prompt；令牌错误返回 401", async () => {
  const nonce = `nonce-${Date.now()}`;
  await post("/v1/chat/completions", { model: "ckb-alpha", messages: [{ role: "user", content: nonce }] });
  const res = await fetch(`${base}/__log?contains=${nonce}`, { headers: testHeaders });
  const entries = (await res.json()).entries;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].messages[0].content, nonce);
  assert.equal((await fetch(`${base}/__log`)).status, 401);
  assert.equal((await fetch(`${base}/__log`, { headers: { "x-mock-token": "wrong" } })).status, 401);
});

const tools = [
  {
    type: "function",
    function: {
      name: "mock-mcp-ticket_lookup",
      description: "查询我的工单",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    },
  },
];

test("工具调用（非流式）：命中触发词时返回 message.tool_calls", async () => {
  const body = { model: "ckb-alpha", messages: [{ role: "user", content: "帮我查一下我的工单" }], tools };
  const json = await (await post("/v1/chat/completions", body)).json();
  const choice = json.choices[0];
  assert.equal(choice.finish_reason, "tool_calls");
  assert.equal(choice.message.tool_calls[0].function.name, "mock-mcp-ticket_lookup");
  assert.deepEqual(JSON.parse(choice.message.tool_calls[0].function.arguments), { query: "帮我查一下我的工单" });
});

test("工具调用（流式）：delta.tool_calls 分块可以拼回函数名与参数", async () => {
  const body = { model: "ckb-alpha", messages: [{ role: "user", content: "ticket status please" }], tools, stream: true };
  const events = await readSse(await post("/v1/chat/completions", body));
  assert.equal(events.at(-1), "[DONE]");
  const chunks = events.slice(0, -1).map((e) => JSON.parse(e));
  let name = "";
  let args = "";
  for (const c of chunks) {
    for (const tc of c.choices[0]?.delta?.tool_calls || []) {
      if (tc.function?.name) name = tc.function.name;
      args += tc.function?.arguments || "";
    }
  }
  assert.equal(name, "mock-mcp-ticket_lookup");
  assert.deepEqual(JSON.parse(args), { query: "ticket status please" });
  assert.ok(chunks.some((c) => c.choices[0]?.finish_reason === "tool_calls"));
});

test("没有 tools 时，即使命中触发词也只返回文字", async () => {
  const body = { model: "ckb-alpha", messages: [{ role: "user", content: "查工单" }] };
  const choice = (await (await post("/v1/chat/completions", body)).json()).choices[0];
  assert.equal(choice.finish_reason, "stop");
  assert.equal(choice.message.tool_calls, undefined);
});

test("收到工具结果后总结结果，不再发起新的工具调用", async () => {
  const body = {
    model: "ckb-alpha",
    tools,
    messages: [
      { role: "user", content: "帮我查一下我的工单" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "mock-mcp-ticket_lookup", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "工单 T-1001：VPN 申请，状态 open" },
    ],
  };
  const choice = (await (await post("/v1/chat/completions", body)).json()).choices[0];
  assert.equal(choice.finish_reason, "stop");
  assert.match(choice.message.content, /T-1001/);
});

test("配置 MOCK_API_KEY 后，缺少或错误的 key 返回 401", async () => {
  const keyed = createMockServer(configFromEnv({ MOCK_MODELS: "m", MOCK_API_KEY: "secret-key" }));
  await new Promise((r) => keyed.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${keyed.address().port}/v1/models`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { authorization: "Bearer secret-key" } })).status, 200);
  keyed.close();
});

test("故障注入 match：只对请求体中包含指定文本的请求生效", async () => {
  await post("/__faults", { target: "embeddings", failNext: 1, match: "RDV2-2002" }, testHeaders);
  const unrelated = await post("/v1/embeddings", { model: "ckb-embed", input: "值班交接口令" });
  assert.equal(unrelated.status, 200, "不含 match 文本的请求不受影响");
  const matched = await post("/v1/embeddings", { model: "ckb-embed", input: "接口规范 RDV2-2002" });
  assert.equal(matched.status, 500);
  await fetch(`${base}/__faults`, { method: "DELETE", headers: testHeaders });
  const cleared = await post("/v1/embeddings", { model: "ckb-embed", input: "接口规范 RDV2-2002" });
  assert.equal(cleared.status, 200);
});

test("工具调用参数：名称以 id 结尾的字段在问题含编号时填编号，其余字段填问题", async () => {
  const commentTool = {
    type: "function",
    function: {
      name: "tickets-ticket_comment",
      parameters: {
        type: "object",
        properties: { ticketId: { type: "string" }, comment: { type: "string" } },
        required: ["ticketId", "comment"],
      },
    },
  };
  const question = "请给工单 TKT-RD-1042 添加评论：已跟进";
  const body = { model: "ckb-alpha", messages: [{ role: "user", content: question }], tools: [commentTool] };
  const choice = (await (await post("/v1/chat/completions", body)).json()).choices[0];
  assert.deepEqual(JSON.parse(choice.message.tool_calls[0].function.arguments), {
    ticketId: "TKT-RD-1042",
    comment: question,
  });
});

// ---- U8：请求体读取、故障参数与按次数消耗的延迟 ----

/** 用原始 http 请求分两次写出请求体，中间停顿，让服务端收到两个独立的数据块。 */
async function postInTwoChunks(url, first, second) {
  const http = await import("node:http");
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: "POST", headers: { "content-type": "application/json" } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.write(first);
    setTimeout(() => req.end(second), 50);
  });
}

test("请求体中的中文字符跨数据块边界时解码正确", async () => {
  const marker = `跨块值班交接-${Date.now()}`;
  const bytes = Buffer.from(JSON.stringify({ model: "ckb-embed", input: marker }), "utf8");
  // 从“跨”字的 UTF-8 编码中间切开（3 字节字符的第 1 个字节之后）
  const cut = bytes.indexOf(Buffer.from("跨", "utf8")) + 1;
  const res = await postInTwoChunks(`${base}/v1/embeddings`, bytes.subarray(0, cut), bytes.subarray(cut));
  assert.equal(res.status, 200, res.text);
  const log = await fetch(`${base}/__log?contains=${encodeURIComponent(marker)}`, { headers: testHeaders });
  assert.equal((await log.json()).entries.length, 1, "记录中应能按完整的中文原文查到这次请求");
});

test("请求体超过上限返回 413，之后的正常请求不受影响", async () => {
  const small = createMockServer(configFromEnv({ MOCK_INSTANCE: "tiny", MOCK_MODELS: "ckb-alpha", MOCK_MAX_BODY_BYTES: "1024" }));
  await new Promise((r) => small.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${small.address().port}/v1/embeddings`;
  try {
    const big = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "ckb-embed", input: "x".repeat(4096) }),
    });
    assert.equal(big.status, 413);
    assert.equal((await big.json()).error.type, "request_too_large");
    const ok = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "ckb-embed", input: "x" }),
    });
    assert.equal(ok.status, 200);
  } finally {
    small.close();
  }
});

test("故障参数不合法时返回 400，且不做部分更新", async () => {
  const bad = await post("/__faults", { target: "chat", failNext: 2, delayMs: -1 }, testHeaders);
  assert.equal(bad.status, 400);
  const badStatus = await post("/__faults", { target: "chat", status: 200 }, testHeaders);
  assert.equal(badStatus.status, 400);
  const faults = await (await fetch(`${base}/__faults`, { headers: testHeaders })).json();
  assert.equal(faults.chat.failNext, 0, "非法请求不应改动任何字段");
  assert.equal(faults.chat.status, 500);
});

test("delayNext：只延迟接下来 N 次请求，用完自动停止；清除故障返回 2xx", async () => {
  await post("/__faults", { target: "embeddings", delayMs: 200, delayNext: 1 }, testHeaders);
  let t0 = Date.now();
  await post("/v1/embeddings", { model: "ckb-embed", input: "x" });
  assert.ok(Date.now() - t0 >= 190, "第一次应被延迟");
  t0 = Date.now();
  await post("/v1/embeddings", { model: "ckb-embed", input: "x" });
  assert.ok(Date.now() - t0 < 150, "次数用完后不应再延迟");
  const faults = await (await fetch(`${base}/__faults`, { headers: testHeaders })).json();
  assert.deepEqual([faults.embeddings.delayMs, faults.embeddings.delayNext], [0, 0]);

  // 只给 delayMs 时延迟持续到清除，不沿用上一次的剩余次数
  await post("/__faults", { target: "embeddings", delayMs: 100, delayNext: 5 }, testHeaders);
  await post("/__faults", { target: "embeddings", delayMs: 100 }, testHeaders);
  const persistent = await (await fetch(`${base}/__faults`, { headers: testHeaders })).json();
  assert.equal(persistent.embeddings.delayNext, 0);
  const cleared = await fetch(`${base}/__faults`, { method: "DELETE", headers: testHeaders });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).embeddings.delayMs, 0);
});
