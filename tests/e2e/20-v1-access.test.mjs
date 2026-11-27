// /v1 访问分级（U5，Covers AE1）：开发者 API 按 key 绑定的用户执行与 Web 一致的权限。
// 默认员工只能访问自己部门的工作区以及自己的 thread；管理类路由只有管理员能用。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  api,
  login,
  USERS,
  v1Chat,
  adminGenerateApiKey,
  adminDeleteApiKey,
  userIdOf,
  findChatByPrompt,
  mockLog,
  markersOf,
  markersIn,
  titlesOf,
  nonce,
  parseSse,
} from "./lib/client.mjs";

let adminToken;
const keys = {};
const issued = [];
const aliceNonces = [];
let financeThreadSlug;

async function issue(username) {
  const key = await adminGenerateApiKey(adminToken, nonce(`${username}-e2e`), await userIdOf(adminToken, username));
  issued.push(key);
  return key.secret;
}

function tagged(question) {
  const tag = nonce("ae1");
  aliceNonces.push(tag);
  return `${question} ${tag}`;
}

before(async () => {
  adminToken = await login(USERS.admin);
  keys.alice = await issue("alice");
  keys.bob = await issue("bob");
  keys.admin = await issue(USERS.admin.username);

  // bob 在财务部建一个 thread，用来验证 alice 无法触达其他部门的 thread
  const created = await api("POST", "/v1/workspace/finance/thread/new", {
    apiKey: keys.bob,
    json: { name: "bob-finance-thread" },
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  financeThreadSlug = created.data.thread.slug;
});

after(async () => {
  if (financeThreadSlug) {
    await api("DELETE", `/v1/workspace/finance/thread/${financeThreadSlug}`, { apiKey: keys.bob });
  }
  for (const key of issued) await adminDeleteApiKey(adminToken, key.id);
});

test("alice 的 key：/v1/auth 通过，工作区列表只有研发部", async () => {
  assert.equal((await api("GET", "/v1/auth", { apiKey: keys.alice })).status, 200);
  const { status, data } = await api("GET", "/v1/workspaces", { apiKey: keys.alice });
  assert.equal(status, 200);
  assert.deepEqual(
    data.workspaces.map((w) => w.slug),
    ["rd"]
  );
});

test("alice 访问财务部的 workspace、chat、stream-chat、vector-search 与 thread 路由一律 404", async () => {
  const q = tagged("差旅报销审批编号是什么？");
  const thread = `/v1/workspace/finance/thread/${financeThreadSlug}`;
  const attempts = [
    ["GET", "/v1/workspace/finance"],
    ["GET", "/v1/workspace/finance/chats"],
    ["POST", "/v1/workspace/finance/chat", { message: q, mode: "chat" }],
    ["POST", "/v1/workspace/finance/stream-chat", { message: q, mode: "chat" }],
    ["POST", "/v1/workspace/finance/vector-search", { query: q }],
    ["POST", "/v1/workspace/finance/thread/new", { name: "x" }],
    ["POST", `${thread}/update`, { name: "x" }],
    ["GET", `${thread}/chats`],
    ["POST", `${thread}/chat`, { message: q, mode: "chat" }],
    ["POST", `${thread}/stream-chat`, { message: q, mode: "chat" }],
    ["DELETE", thread],
  ];
  for (const [method, route, json] of attempts) {
    const res = await api(method, route, { apiKey: keys.alice, json });
    assert.equal(res.status, 404, `${method} ${route} 应为 404，实际 ${res.status}`);
    assert.deepEqual(markersIn(res.text, markersOf("finance")), [], `${method} ${route} 泄露了财务部内容`);
  }
  // 不存在的工作区与无权访问的工作区返回相同的结果，不暴露工作区是否存在
  const unknown = await api("GET", "/v1/workspace/no-such-workspace", { apiKey: keys.alice });
  assert.equal(unknown.status, 404);
});

test("alice 在研发部提问：200，sources 只来自研发部，回答走端点 A", async () => {
  const res = await v1Chat(keys.alice, "rd", tagged("值班交接口令是什么？"));
  assert.equal(res.status, 200, res.text);
  assert.match(res.data.textResponse, /mock:alpha/);
  assert.ok(res.data.sources.length > 0);
  const rdTitles = titlesOf("rd");
  for (const source of res.data.sources) assert.ok(rdTitles.has(source.title), source.title);
  assert.ok(markersIn(res.data.sources, markersOf("rd")).length > 0);

  const stream = await api("POST", "/v1/workspace/rd/stream-chat", {
    apiKey: keys.alice,
    json: { message: tagged("接口规范编号是多少？"), mode: "chat" },
  });
  assert.equal(stream.status, 200);
  const events = parseSse(stream.text);
  assert.ok(events.some((e) => Array.isArray(e.sources) && e.sources.length > 0));

  const search = await api("POST", "/v1/workspace/rd/vector-search", {
    apiKey: keys.alice,
    json: { query: tagged("值班") },
  });
  assert.equal(search.status, 200);
  assert.ok(search.data.results.length > 0);
});

test("alice 调用管理、文档、系统、用户、embed、MCP 路由返回 403；管理员同样的读接口返回 200", async () => {
  const adminReads = [
    "/v1/admin/users",
    "/v1/admin/is-multi-user-mode",
    "/v1/documents",
    "/v1/system",
    "/v1/system/vector-count",
    "/v1/users",
    "/v1/embed",
    "/v1/mcp-servers",
  ];
  for (const route of adminReads) {
    assert.equal((await api("GET", route, { apiKey: keys.alice })).status, 403, `alice GET ${route}`);
    assert.equal((await api("GET", route, { apiKey: keys.admin })).status, 200, `admin GET ${route}`);
  }
  const adminWrites = [
    ["POST", "/v1/admin/users/new", { username: "intruder", password: "Intruder-12345", role: "admin" }],
    ["POST", "/v1/system/update-env", { DisableTelemetry: "false" }],
    ["POST", "/v1/document/raw-text", { textContent: "x", metadata: { title: "x" } }],
    ["POST", "/v1/mcp-servers/new", { name: "evil", config: { command: "true" } }],
    ["POST", "/v1/embed/new", { workspace_slug: "finance" }],
  ];
  for (const [method, route, json] of adminWrites) {
    assert.equal((await api(method, route, { apiKey: keys.alice, json })).status, 403, `alice ${method} ${route}`);
  }
  const users = await api("GET", "/v1/admin/users", { apiKey: keys.admin });
  assert.equal(
    users.data.users.some((u) => u.username === "intruder"),
    false,
    "被拒绝的写操作不应产生任何效果"
  );
});

test("alice 调用工作区写操作（新建、删除、改设置、改嵌入、置顶）返回 403", async () => {
  const writes = [
    ["POST", "/v1/workspace/new", { name: "alice-ws" }],
    ["DELETE", "/v1/workspace/rd"],
    ["POST", "/v1/workspace/rd/update", { name: "hacked" }],
    ["POST", "/v1/workspace/rd/update-embeddings", { adds: [], deletes: [] }],
    ["POST", "/v1/workspace/rd/update-pin", { docPath: "x", pinStatus: true }],
  ];
  for (const [method, route, json] of writes) {
    assert.equal((await api(method, route, { apiKey: keys.alice, json })).status, 403, `${method} ${route}`);
  }
  const { data } = await api("GET", "/v1/workspace/rd", { apiKey: keys.alice });
  assert.equal(data.workspace[0].name, "研发部", "工作区设置不应被改动");
});

test("冒名：alice 在请求体里传 bob 的 userId，thread 与聊天记录仍归属 alice；bob 读不到 alice 的 thread", async () => {
  const bobId = await userIdOf(adminToken, "bob");
  const created = await api("POST", "/v1/workspace/rd/thread/new", {
    apiKey: keys.alice,
    json: { name: "alice-thread", userId: bobId },
  });
  assert.equal(created.status, 200, created.text);
  const thread = created.data.thread;
  assert.equal(thread.user_id, await userIdOf(adminToken, "alice"));
  try {
    const prompt = tagged("冒名测试");
    const chat = await api("POST", `/v1/workspace/rd/thread/${thread.slug}/chat`, {
      apiKey: keys.alice,
      json: { message: prompt, mode: "chat", userId: bobId },
    });
    assert.equal(chat.status, 200, chat.text);
    const record = await findChatByPrompt(adminToken, prompt);
    assert.ok(record, "应能在管理员聊天记录中找到这条记录");
    assert.equal(record.user.username, "alice");

    const bobRead = await api("GET", `/v1/workspace/rd/thread/${thread.slug}/chats`, { apiKey: keys.bob });
    assert.equal(bobRead.status, 404);
  } finally {
    await api("DELETE", `/v1/workspace/rd/thread/${thread.slug}`, { apiKey: keys.alice });
  }
});

test("OpenAI 兼容接口：模型与向量库列表只含所属工作区；以财务部 slug 作为 model 返回 404", async () => {
  const models = await api("GET", "/v1/openai/models", { apiKey: keys.alice });
  assert.deepEqual(
    models.data.data.map((m) => m.id),
    ["rd"]
  );
  const stores = await api("GET", "/v1/openai/vector_stores", { apiKey: keys.alice });
  assert.deepEqual(
    stores.data.data.map((s) => s.id),
    ["rd"]
  );
  const denied = await api("POST", "/v1/openai/chat/completions", {
    apiKey: keys.alice,
    json: { model: "finance", messages: [{ role: "user", content: tagged("报销编号？") }] },
  });
  assert.equal(denied.status, 404);
  assert.deepEqual(markersIn(denied.text, markersOf("finance")), []);
  const allowed = await api("POST", "/v1/openai/chat/completions", {
    apiKey: keys.alice,
    json: { model: "rd", messages: [{ role: "user", content: tagged("值班口令？") }] },
  });
  assert.equal(allowed.status, 200, allowed.text);
});

test("公开豁免：env-dump 不需要 key", async () => {
  assert.equal((await api("GET", "/v1/system/env-dump")).status, 200);
});

test("alice 发起的所有请求中，mock 模型收到的 prompt 都不含财务部暗号", async () => {
  assert.ok(aliceNonces.length > 0);
  for (const tag of aliceNonces) {
    for (const which of ["a", "b"]) {
      const entries = await mockLog(which, tag);
      assert.deepEqual(markersIn(entries, markersOf("finance")), [], `mock-${which} 中 ${tag} 的请求含财务部暗号`);
    }
  }
});
