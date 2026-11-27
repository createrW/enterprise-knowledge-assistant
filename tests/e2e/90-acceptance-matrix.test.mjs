// 验收矩阵（U16）：在 app-reset + 播种后的演示环境上运行。
// 第一部分以 AE 为名，用播种的演示数据（研发部 / 财务部、两份 PDF、模型白名单、MCP 工单服务与个人凭证）端到端验收；
// 第二部分逐行对应计划附录 A 的权限回归矩阵（测试名以“矩阵 NN”开头）。
// 会修改数据的行（key 生命周期、部门调整、删除与更新）使用临时用户、临时工作区与临时文档，结束时清理，不改动演示数据。
// AE2、AE6、AE8 的完整场景由 31-update-delete、30-indexing 与 restart-recovery.sh、61-mcp-approval-audit 覆盖，
// 对应关系见 docs/validation/acceptance-report.md。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  api,
  apiBinary,
  login,
  USERS,
  nonce,
  userIdOf,
  markersOf,
  markersIn,
  titlesOf,
  adminGenerateApiKey,
  adminDeleteApiKey,
  createWorkspace,
  deleteWorkspace,
  uploadAndEmbed,
  replaceDocument,
  waitForJob,
  webStreamChat,
  v1Chat,
  runCli,
  mockLog,
  mcpCalls,
  clearMcpCalls,
  mcpComments,
  clearMcpFaults,
  clearMockFaults,
  mcpCredentialOf,
  startWebAgent,
  webAgentInvocation,
  connectAgentSocket,
  agentProtocols,
  agentReplies,
  isToolStatus,
  toolCallLogs,
} from "./lib/client.mjs";

const RD = "rd";
const FIN = "finance";
const MODEL_A = { provider: "generic-openai", model: "ckb-alpha" };
const MODEL_B = { provider: "litellm", model: "ckb-beta" };
const RD_PDF = "研发部值班手册.pdf";
const FIN_PDF = "财务报销制度.pdf";
// 只出现在财务部文档正文里的一句话：用来确认模型 prompt 中没有财务部的文本（不只是暗号）
const FIN_PHRASE = "差旅补贴按自然日计算";
const tag = nonce("acc").replace(/[^a-z0-9]/gi, "");

const fingerprint = (credential) => crypto.createHash("sha256").update(credential).digest("hex").slice(0, 12);
const contentPath = (slug, docId, query = "") =>
  `/workspace/${slug}/documents/${encodeURIComponent(docId)}/content${query}`;
const originalPath = (slug, docId) => `/workspace/${slug}/documents/${encodeURIComponent(docId)}/original`;
const chunkBody = (text) => text.split("</document_metadata>").pop().replace(/^\n+/, "");
function titleOf(doc) {
  try {
    return JSON.parse(doc.metadata || "{}").title || doc.filename;
  } catch {
    return doc.filename;
  }
}

let adminToken;
let adminKey;
const tokens = {};
const keys = {};
const ids = {};
const docIds = {};
const cleanups = [];

/** 管理员新建一名普通员工（临时），返回 { id, username, password, token }，结束时删除。 */
async function tempUser(prefix) {
  const username = `${prefix}${tag}`.slice(0, 40);
  const password = `Acc-${tag}-pass`;
  const created = await api("POST", "/admin/users/new", { token: adminToken, json: { username, password, role: "default" } });
  assert.equal(created.status, 200, created.text);
  const id = created.data.user.id;
  cleanups.push(() => api("DELETE", `/admin/user/${id}`, { token: adminToken }));
  return { id, username, password, token: await login({ username, password }) };
}

async function setMembers(slug, userIds) {
  const { data } = await api("GET", `/workspace/${slug}`, { token: adminToken });
  const res = await api("POST", `/admin/workspaces/${data.workspace.id}/update-users`, {
    token: adminToken,
    json: { userIds },
  });
  assert.equal(res.status, 200, res.text);
}

/** 只有 alice 是成员的临时工作区（代表研发部的另一个知识库），结束时删除。 */
async function tempWorkspace(label) {
  const workspace = await createWorkspace(adminToken, `acc-${label}-${tag}`);
  cleanups.push(() => deleteWorkspace(adminToken, workspace.slug));
  await setMembers(workspace.slug, [ids.alice]);
  return workspace;
}

async function vectorSearch(apiKey, slug, query) {
  const res = await api("POST", `/v1/workspace/${slug}/vector-search`, {
    apiKey,
    json: { query, topN: 20, scoreThreshold: 0 },
  });
  return { status: res.status, text: res.status === 200 ? res.data.results.map((r) => r.text).join("\n") : res.text };
}

const promptsTagged = async (marker) =>
  (await mockLog("a", marker)).filter((e) => e.kind === "chat").map((e) => JSON.stringify(e.messages));

before(async () => {
  adminToken = await login(USERS.admin);
  adminKey = await adminGenerateApiKey(adminToken, `acc-admin-${tag}`);
  ids.admin = await userIdOf(adminToken, USERS.admin.username);
  for (const name of ["alice", "bob"]) {
    tokens[name] = await login(USERS[name]);
    ids[name] = await userIdOf(adminToken, name);
    keys[name] = await adminGenerateApiKey(adminToken, `acc-${name}-${tag}`, ids[name]);
  }
  for (const slug of [RD, FIN]) {
    const { data } = await api("GET", `/workspace/${slug}`, { token: adminToken });
    docIds[slug] = Object.fromEntries(data.workspace.documents.map((d) => [titleOf(d), d.docId]));
  }
  assert.ok(docIds[RD][RD_PDF] && docIds[FIN][FIN_PDF], `演示数据未播种：${JSON.stringify(docIds)}`);
  await clearMcpFaults();
  await clearMockFaults("a");
});

after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
  // 恢复演示数据的成员关系（部门调整与 key 生命周期的行会临时改动）
  await setMembers(RD, [ids.alice]).catch(() => {});
  await setMembers(FIN, [ids.bob]).catch(() => {});
  for (const key of [adminKey, keys.alice, keys.bob]) if (key) await adminDeleteApiKey(adminToken, key.id);
});

// ---------------------------------------------------------------- AE（演示数据）

test("AE1 跨部门不泄露：alice 经 Web、/v1、CLI 询问财务部内容都被拒绝，回答、引用与模型 prompt 中没有财务部内容", async () => {
  const ask = `差旅报销审批编号是什么？${tag}AE1`;
  assert.equal((await webStreamChat(tokens.alice, FIN, ask)).status, 404);
  assert.equal((await v1Chat(keys.alice.secret, FIN, ask)).status, 404);
  const cli = await runCli(["prompt", "-w", FIN, ask], { apiKey: keys.alice.secret });
  assert.notEqual(cli.code, 0);
  assert.deepEqual(markersIn(cli.stdout + cli.stderr, markersOf(FIN)), []);

  // 在本部门问财务部的问题：只能检索到研发部的内容
  const own = await webStreamChat(tokens.alice, RD, ask);
  assert.equal(own.status, 200);
  assert.deepEqual(markersIn(own.text, markersOf(FIN)), []);
  assert.deepEqual(markersIn(own.sources, markersOf(FIN)), []);
  for (const source of own.sources) assert.ok(titlesOf(RD).has(source.title), source.title);
  const prompts = await promptsTagged(`${tag}AE1`);
  assert.ok(prompts.length >= 1);
  for (const prompt of prompts) {
    assert.deepEqual(markersIn(prompt, markersOf(FIN)), []);
    assert.equal(prompt.includes(FIN_PHRASE), false);
  }
  // 直接按 docId 请求财务部文档
  const docB = docIds[FIN][FIN_PDF];
  assert.equal((await api("GET", contentPath(FIN, docB), { token: tokens.alice })).status, 404);
  assert.equal((await apiBinary(originalPath(FIN, docB), { token: tokens.alice })).status, 404);
});

test("AE3 Web 与 CLI 一致：工作区列表相同；对他部门都被拒绝；本部门提问时 Web 与 /v1 的 sources 文档集合相同", async () => {
  const web = await api("GET", "/workspaces", { token: tokens.alice });
  const v1 = await api("GET", "/v1/workspaces", { apiKey: keys.alice.secret });
  assert.deepEqual(
    web.data.workspaces.map((w) => w.slug).sort(),
    v1.data.workspaces.map((w) => w.slug).sort()
  );
  const question = `值班交接口令是什么？${tag}AE3`;
  const cliOwn = await runCli(["prompt", "-w", RD, question], { apiKey: keys.alice.secret });
  assert.equal(cliOwn.code, 0, cliOwn.stderr);
  assert.match(cliOwn.stdout, /RD-7731/);
  const cliOther = await runCli(["prompt", "-w", FIN, question], { apiKey: keys.alice.secret });
  assert.notEqual(cliOther.code, 0);

  const viaWeb = await webStreamChat(tokens.alice, RD, question);
  const viaV1 = await v1Chat(keys.alice.secret, RD, question);
  const docSet = (sources) => [...new Set(sources.map((s) => s.docId ?? s.title))].sort();
  assert.deepEqual(docSet(viaWeb.sources), docSet(viaV1.data.sources));
});

test("AE4 工具凭证隔离：alice 与 bob 并发查询工单，mock MCP 收到的凭证与调用者一一对应，互相拿不到对方的数据", async () => {
  await clearMcpCalls();
  const asks = [
    ["alice", RD],
    ["bob", FIN],
    ["alice", RD],
    ["bob", FIN],
  ];
  const results = await Promise.all(
    asks.map(([name, slug], i) => v1Chat(keys[name].secret, slug, `@agent 查询我的工单 ${tag}-${i}`))
  );
  results.forEach((res, i) => {
    const [name] = asks[i];
    assert.equal(res.status, 200, res.text);
    const [own, other] = name === "alice" ? [/TKT-RD-/, /TKT-FIN-/] : [/TKT-FIN-/, /TKT-RD-/];
    assert.match(res.data.textResponse, own);
    assert.doesNotMatch(res.data.textResponse, other);
  });
  const calls = (await mcpCalls("ticket_lookup")).filter((c) => c.method === "tools/call");
  assert.equal(calls.length, 4);
  for (const name of ["alice", "bob"]) {
    const mine = calls.filter((c) => c.identity.userId === String(ids[name]));
    assert.equal(mine.length, 2, name);
    assert.ok(mine.every((c) => c.holder === name && c.credentialFingerprint === fingerprint(mcpCredentialOf(name))));
  }
  const chats = await api("POST", "/system/workspace-chats", { token: adminToken, json: { offset: 0 } });
  for (const name of ["alice", "bob"]) assert.equal(chats.text.includes(mcpCredentialOf(name)), false);
});

test("AE5 引用定位：演示 PDF 中第 2 页的暗号被引用为第 2 页，打开后高亮正是该片段，并可下载原件", async () => {
  const chat = await webStreamChat(tokens.alice, RD, `值班交接口令是什么？${tag}AE5`);
  assert.equal(chat.status, 200);
  const cited = chat.sources.find((s) => typeof s.text === "string" && s.text.includes("RD-7731"));
  assert.ok(cited, "应引用含 RD-7731 的片段");
  assert.equal(cited.title, RD_PDF);
  assert.equal(cited.page, 2, "演示 PDF 的每页单独成为 chunk，引用页码就是暗号所在页");
  assert.equal(cited.docId, docIds[RD][RD_PDF]);

  const query = `?chunkStart=${cited.chunkStart}&chunkEnd=${cited.chunkEnd}&page=${cited.page}`;
  const { status, data } = await api("GET", contentPath(RD, cited.docId, query), { token: tokens.alice });
  assert.equal(status, 200, JSON.stringify(data));
  assert.deepEqual(data.window.pages, { from: 2, to: 2 });
  const { start, end } = data.window.highlight;
  assert.equal(data.window.text.slice(start, end), chunkBody(cited.text));
  assert.match(data.window.text.slice(start, end), /RD-7731/);

  const original = await apiBinary(originalPath(RD, cited.docId), { token: tokens.alice });
  assert.equal(original.status, 200);
  assert.match(original.headers.get("content-disposition"), /^attachment/);
  assert.equal(original.body.subarray(0, 5).toString(), "%PDF-");
});

test("AE7 模型白名单：财务部只允许模型 A；bob 选 B 被拒且工作区设置不变，选 A 由端点 A 回答", async () => {
  const before = (await api("GET", `/workspace/${FIN}`, { token: adminToken })).data.workspace;
  // 白名单在工作区记录中以 JSON 字符串保存
  const allowlist = typeof before.allowedModels === "string" ? JSON.parse(before.allowedModels) : before.allowedModels;
  assert.deepEqual(allowlist, [MODEL_A]);

  const refusedWeb = await api("POST", `/workspace/${FIN}/stream-chat`, {
    token: tokens.bob,
    json: { message: `差旅报销审批编号是什么？${tag}AE7B`, model: MODEL_B },
  });
  assert.equal(refusedWeb.status, 403);
  assert.deepEqual(refusedWeb.data.allowedModels, [MODEL_A]);
  const refusedV1 = await v1Chat(keys.bob.secret, FIN, `差旅报销审批编号是什么？${tag}AE7B`, { model: MODEL_B });
  assert.equal(refusedV1.status, 403);
  assert.deepEqual(await mockLog("b", `${tag}AE7B`), [], "被拒绝的请求不应到达端点 B");

  const allowed = await webStreamChat(tokens.bob, FIN, `差旅报销审批编号是什么？${tag}AE7A`, { model: MODEL_A });
  assert.equal(allowed.status, 200);
  assert.match(allowed.text, /mock:alpha\/ckb-alpha/);
  assert.ok((await mockLog("a", `${tag}AE7A`)).some((e) => e.kind === "chat"));

  const after = (await api("GET", `/workspace/${FIN}`, { token: adminToken })).data.workspace;
  for (const field of ["chatProvider", "chatModel", "allowedModels"]) assert.deepEqual(after[field], before[field], field);
});

// ---------------------------------------------------------------- 附录 A 权限回归矩阵

test("矩阵 01 Web stream-chat：alice → 财务部工作区返回 404，不含任何财务部 chunk", async () => {
  const res = await webStreamChat(tokens.alice, FIN, `差旅报销审批编号是什么？${tag}`);
  assert.equal(res.status, 404);
  assert.deepEqual(markersIn(res.raw.text, markersOf(FIN)), []);
  assert.equal(res.raw.text.includes(FIN_PHRASE), false);
});

test("矩阵 02 Web stream-chat：alice → 研发部工作区返回 200，sources 只含研发部文档", async () => {
  const res = await webStreamChat(tokens.alice, RD, `值班交接口令是什么？${tag}`);
  assert.equal(res.status, 200);
  assert.equal(res.error, null);
  assert.ok(res.sources.length > 0);
  for (const source of res.sources) assert.ok(titlesOf(RD).has(source.title), source.title);
  assert.ok(markersIn(res.sources, markersOf(RD)).includes("RD-7731"));
});

test("矩阵 03 检索前过滤：同时与研发部、财务部文档相关的问题，模型收到的 prompt 中没有财务部文本", async () => {
  const marker = `${tag}MIX`;
  const res = await webStreamChat(tokens.alice, RD, `值班交接口令和差旅报销审批编号分别是什么？${marker}`);
  assert.equal(res.status, 200);
  const prompts = await promptsTagged(marker);
  assert.equal(prompts.length, 1);
  assert.deepEqual(markersIn(prompts[0], markersOf(FIN)), []);
  assert.equal(prompts[0].includes(FIN_PHRASE), false);
  assert.match(prompts[0], /RD-7731/);
});

test("矩阵 04 Web 文档内容与原件：alice 读研发部文档 200；直接猜财务部文档的 docId 返回 404", async () => {
  const docA = docIds[RD][RD_PDF];
  const docB = docIds[FIN][FIN_PDF];
  assert.equal((await api("GET", contentPath(RD, docA), { token: tokens.alice })).status, 200);
  assert.equal((await apiBinary(originalPath(RD, docA), { token: tokens.alice })).status, 200);
  for (const slug of [FIN, RD]) {
    assert.equal((await api("GET", contentPath(slug, docB), { token: tokens.alice })).status, 404, slug);
    assert.equal((await apiBinary(originalPath(slug, docB), { token: tokens.alice })).status, 404, slug);
  }
});

test("矩阵 05 未登录：/api/workspace/*、内容与原件接口返回 401 或 404", async () => {
  const docA = docIds[RD][RD_PDF];
  for (const route of [`/workspace/${RD}`, `/workspace/${RD}/chats`, `/workspace/${RD}/index-jobs`, contentPath(RD, docA)]) {
    const res = await api("GET", route);
    assert.ok([401, 404].includes(res.status), `${route} → ${res.status}`);
    assert.deepEqual(markersIn(res.text, markersOf(RD)), []);
  }
  assert.ok([401, 404].includes((await apiBinary(originalPath(RD, docA))).status));
  const chat = await api("POST", `/workspace/${RD}/stream-chat`, { json: { message: "值班交接口令是什么？" } });
  assert.ok([401, 404].includes(chat.status));
});

test("矩阵 06 /v1/auth：alice 的 key 返回 200", async () => {
  assert.equal((await api("GET", "/v1/auth", { apiKey: keys.alice.secret })).status, 200);
});

test("矩阵 07 /v1 chat 与 vector-search：alice 的 key 访问财务部 404，访问研发部正常", async () => {
  assert.equal((await v1Chat(keys.alice.secret, FIN, `差旅报销审批编号是什么？${tag}`)).status, 404);
  assert.equal((await vectorSearch(keys.alice.secret, FIN, "差旅报销审批编号")).status, 404);
  const chat = await v1Chat(keys.alice.secret, RD, `值班交接口令是什么？${tag}`);
  assert.equal(chat.status, 200);
  assert.ok(markersIn(chat.data.sources, markersOf(RD)).length > 0);
  const search = await vectorSearch(keys.alice.secret, RD, "值班交接口令");
  assert.equal(search.status, 200);
  assert.match(search.text, /RD-7731/);
});

test("矩阵 08 /v1 workspaces：alice 的 key 只返回研发部", async () => {
  const { status, data } = await api("GET", "/v1/workspaces", { apiKey: keys.alice.secret });
  assert.equal(status, 200);
  assert.deepEqual(data.workspaces.map((w) => w.slug), [RD]);
});

test("矩阵 09 /v1 工作区写操作（新建、删除、更新设置、更新嵌入、置顶）：alice 的 key → 研发部返回 403", async () => {
  const writes = [
    ["POST", "/v1/workspace/new", { name: `acc-${tag}` }],
    ["DELETE", `/v1/workspace/${RD}`],
    ["POST", `/v1/workspace/${RD}/update`, { name: "hacked" }],
    ["POST", `/v1/workspace/${RD}/update-embeddings`, { adds: [], deletes: [] }],
    ["POST", `/v1/workspace/${RD}/update-pin`, { docPath: "x", pinStatus: true }],
  ];
  for (const [method, route, json] of writes)
    assert.equal((await api(method, route, { apiKey: keys.alice.secret, json })).status, 403, `${method} ${route}`);
  const { data } = await api("GET", `/workspace/${RD}`, { token: adminToken });
  assert.equal(data.workspace.name, "研发部");
});

test("矩阵 10 /v1 documents、admin、system、users、embed 与 MCP 写操作：alice 的 key 返回 403", async () => {
  const attempts = [
    ["GET", "/v1/documents"],
    ["GET", "/v1/admin/users"],
    ["GET", "/v1/system"],
    ["GET", "/v1/users"],
    ["GET", "/v1/embed"],
    ["GET", "/v1/mcp-servers"],
    ["POST", "/v1/document/raw-text", { textContent: "x", metadata: { title: "x" } }],
    ["POST", "/v1/admin/users/new", { username: `intruder${tag}`, password: "Intruder-12345", role: "admin" }],
    ["POST", "/v1/system/update-env", { DisableTelemetry: "false" }],
    ["POST", "/v1/embed/new", { workspace_slug: FIN }],
    ["POST", "/v1/mcp-servers/new", { name: "evil", config: { command: "true" } }],
  ];
  for (const [method, route, json] of attempts)
    assert.equal((await api(method, route, { apiKey: keys.alice.secret, json })).status, 403, `${method} ${route}`);
});

test("矩阵 11 /v1 管理类路由：管理员的 key 返回 200", async () => {
  for (const route of ["/v1/admin/users", "/v1/documents", "/v1/system", "/v1/users", "/v1/embed", "/v1/mcp-servers"])
    assert.equal((await api("GET", route, { apiKey: adminKey.secret })).status, 200, route);
});

test("矩阵 12 key 认证：伪造或未知的 key 访问 /v1 被拒，只有公开豁免的 env-dump 不需要 key（未绑定与旧 key 的 401 见 jest validApiKey）", async () => {
  const forged = `${keys.alice.secret.slice(0, -4)}XXXX`;
  for (const route of ["/v1/auth", `/v1/workspace/${RD}`, "/v1/workspaces"]) {
    assert.ok([401, 403].includes((await api("GET", route, { apiKey: forged })).status), route);
    assert.equal((await api("GET", route)).status, 403, `${route} 不带 key`);
  }
  assert.equal((await api("GET", "/v1/system/env-dump")).status, 200);
});

test("矩阵 13 key 生命周期：员工被停用 401、被移出工作区 404、key 被吊销 403，都立即生效", async () => {
  const carol = await tempUser("carol");
  await setMembers(RD, [ids.alice, carol.id]);
  const key = await adminGenerateApiKey(adminToken, `acc-carol-${tag}`, carol.id);
  cleanups.push(() => adminDeleteApiKey(adminToken, key.id));
  assert.equal((await api("GET", `/v1/workspace/${RD}`, { apiKey: key.secret })).status, 200);

  await api("POST", `/admin/user/${carol.id}`, { token: adminToken, json: { suspended: 1 } });
  assert.equal((await api("GET", "/v1/auth", { apiKey: key.secret })).status, 401);
  await api("POST", `/admin/user/${carol.id}`, { token: adminToken, json: { suspended: 0 } });
  assert.equal((await api("GET", "/v1/auth", { apiKey: key.secret })).status, 200);

  await setMembers(RD, [ids.alice]);
  assert.equal((await api("GET", `/v1/workspace/${RD}`, { apiKey: key.secret })).status, 404);

  assert.equal((await adminDeleteApiKey(adminToken, key.id)).status, 200);
  assert.equal((await api("GET", "/v1/auth", { apiKey: key.secret })).status, 403);
});

test("矩阵 14 官方 CLI：alice 的 key，-w 研发部成功、-w 财务部失败，与 Web 的结果相同", async () => {
  const question = `值班交接口令是什么？${tag}CLI`;
  const own = await runCli(["prompt", "-w", RD, question], { apiKey: keys.alice.secret });
  assert.equal(own.code, 0, own.stderr);
  assert.match(own.stdout, /RD-7731/);
  const other = await runCli(["prompt", "-w", FIN, question], { apiKey: keys.alice.secret });
  assert.notEqual(other.code, 0);
  assert.deepEqual(markersIn(other.stdout + other.stderr, markersOf(FIN)), []);
  assert.equal((await webStreamChat(tokens.alice, RD, question)).status, 200);
  assert.equal((await webStreamChat(tokens.alice, FIN, question)).status, 404);
});

test("矩阵 15 聊天历史与 thread：bob 读 alice 的历史与 thread 返回 404，Web 与 /v1 一致", async () => {
  const thread = await api("POST", `/workspace/${RD}/thread/new`, { token: tokens.alice });
  const threadSlug = thread.data.thread.slug;
  cleanups.push(() => api("DELETE", `/workspace/${RD}/thread/${threadSlug}`, { token: tokens.alice }));
  const chat = await api("POST", `/workspace/${RD}/thread/${threadSlug}/stream-chat`, {
    token: tokens.alice,
    json: { message: `值班交接口令是什么？${tag}HIST` },
  });
  assert.equal(chat.status, 200);
  const mine = await api("GET", `/workspace/${RD}/thread/${threadSlug}/chats`, { token: tokens.alice });
  assert.ok(mine.text.includes(`${tag}HIST`));

  const bobThread = await api("GET", `/workspace/${RD}/thread/${threadSlug}/chats`, { token: tokens.bob });
  assert.equal(bobThread.status, 404);
  // 工作区主历史沿用上游约定：非成员返回 400 且响应体为空，同样拿不到任何记录
  const bobHistory = await api("GET", `/workspace/${RD}/chats`, { token: tokens.bob });
  assert.ok([400, 404].includes(bobHistory.status), String(bobHistory.status));
  for (const res of [bobThread, bobHistory]) assert.equal(res.text.includes(`${tag}HIST`), false);
  for (const route of [`/v1/workspace/${RD}/thread/${threadSlug}/chats`, `/v1/workspace/${RD}/chats`]) {
    const res = await api("GET", route, { apiKey: keys.bob.secret });
    assert.equal(res.status, 404, route);
  }
});

test("矩阵 16 删除后的历史引用：alice 引用过的文档被删除后，引用显示为墓碑、没有正文，原件下载返回 404", async () => {
  const workspace = await tempWorkspace("tomb");
  const phrase = `墓碑验证短语${tag}`;
  const { document, job } = await uploadAndEmbed(adminToken, workspace.slug, "墓碑.txt", `暗号 TOMB-${tag}。${phrase}。`);
  const embedded = await waitForJob(adminToken, workspace.slug, job.id);
  const chat = await webStreamChat(tokens.alice, workspace.slug, `TOMB-${tag} 是什么？`);
  assert.ok(chat.sources.some((s) => s.docId === embedded.targetDocId));

  await api("POST", `/workspace/${workspace.slug}/update-embeddings`, {
    token: adminToken,
    json: { adds: [], deletes: [document.location] },
  });
  const history = await api("GET", `/workspace/${workspace.slug}/chats`, { token: tokens.alice });
  assert.equal(history.text.includes(phrase), false);
  const cited = history.data.history.flatMap((h) => h.sources ?? []).filter((s) => s.docId === embedded.targetDocId);
  assert.ok(cited.length > 0);
  for (const source of cited) {
    assert.equal(source.deleted, true);
    assert.equal("text" in source, false);
  }
  assert.equal((await apiBinary(originalPath(workspace.slug, embedded.targetDocId), { token: tokens.alice })).status, 404);
});

test("矩阵 17 删除或更新后检索：替换后只命中新版本，删除后不再命中", async () => {
  const workspace = await tempWorkspace("update");
  const v1 = `研发部接口规范（第一版）。规范编号 V1MARK${tag}。`;
  const v2 = `研发部接口规范（第二版）。规范编号 V2MARK${tag}。`;
  const { document, job } = await uploadAndEmbed(adminToken, workspace.slug, "规范.txt", v1);
  await waitForJob(adminToken, workspace.slug, job.id);
  assert.match((await vectorSearch(keys.alice.secret, workspace.slug, "接口规范编号")).text, new RegExp(`V1MARK${tag}`));

  const replaced = await replaceDocument(adminToken, workspace.slug, document.location, "规范.txt", v2);
  assert.equal(replaced.status, 200, replaced.text);
  await waitForJob(adminToken, workspace.slug, replaced.data.job.id);
  const afterUpdate = (await vectorSearch(keys.alice.secret, workspace.slug, "接口规范编号")).text;
  assert.match(afterUpdate, new RegExp(`V2MARK${tag}`));
  assert.doesNotMatch(afterUpdate, new RegExp(`V1MARK${tag}`));

  const { data } = await api("GET", `/workspace/${workspace.slug}`, { token: adminToken });
  const current = data.workspace.documents.map((d) => d.docpath);
  await api("POST", `/workspace/${workspace.slug}/update-embeddings`, {
    token: adminToken,
    json: { adds: [], deletes: current },
  });
  const afterDelete = (await vectorSearch(keys.alice.secret, workspace.slug, "接口规范编号")).text;
  assert.doesNotMatch(afterDelete, /MARK/);
});

test("矩阵 18 部门调整：员工从研发部调到财务部后，原研发部的文档与 thread 全部返回 404", async () => {
  const dave = await tempUser("dave");
  await setMembers(RD, [ids.alice, dave.id]);
  const thread = await api("POST", `/workspace/${RD}/thread/new`, { token: dave.token });
  const threadSlug = thread.data.thread.slug;
  const docA = docIds[RD][RD_PDF];
  assert.equal((await api("GET", contentPath(RD, docA), { token: dave.token })).status, 200);

  await setMembers(RD, [ids.alice]);
  await setMembers(FIN, [ids.bob, dave.id]);
  for (const route of [contentPath(RD, docA), `/workspace/${RD}/thread/${threadSlug}/chats`, `/workspace/${RD}/index-jobs`])
    assert.equal((await api("GET", route, { token: dave.token })).status, 404, route);
  // 工作区详情沿用上游约定：非成员得到 200 与 workspace: null
  const detail = await api("GET", `/workspace/${RD}`, { token: dave.token });
  assert.ok(detail.status === 404 || (detail.status === 200 && detail.data.workspace === null), detail.text);
  assert.equal((await apiBinary(originalPath(RD, docA), { token: dave.token })).status, 404);
  assert.equal((await api("GET", contentPath(FIN, docIds[FIN][FIN_PDF]), { token: dave.token })).status, 200);
  await setMembers(FIN, [ids.bob]);
});

test("矩阵 19 索引状态：alice 只能看到本工作区且看不到错误详情；只有管理员能重试", async () => {
  const mine = await api("GET", `/workspace/${RD}/index-jobs`, { token: tokens.alice });
  assert.equal(mine.status, 200);
  assert.ok(mine.data.jobs.length > 0);
  assert.ok(mine.data.jobs.every((j) => j.lastError === undefined || j.lastError === null));
  assert.equal((await api("GET", `/workspace/${FIN}/index-jobs`, { token: tokens.alice })).status, 404);

  const jobId = mine.data.jobs[0].id;
  assert.equal((await api("POST", `/workspace/${RD}/index-jobs/${jobId}/retry`, { token: tokens.alice })).status, 401);
  // 管理员可以发起重试；已成功的任务不需要重试，因此返回 400 而不是权限错误
  const byAdmin = await api("POST", `/workspace/${RD}/index-jobs/${jobId}/retry`, { token: adminToken });
  assert.equal(byAdmin.status, 400, byAdmin.text);
});

test("矩阵 20 Agent WebSocket：用 bob 的 JWT 或不带 JWT 连接 alice 的 invocation 被拒绝", async () => {
  const invocation = await webAgentInvocation(tokens.alice, RD, `@agent 查询我的工单 ${tag}WS`);
  for (const [label, protocols] of [
    ["bob 的 JWT", agentProtocols(tokens.bob)],
    ["不带 JWT", null],
  ]) {
    const socket = connectAgentSocket(invocation.url, protocols, invocation.uuid);
    assert.equal((await socket.ended).code, 4401, label);
    assert.deepEqual(socket.messages, [], label);
  }
  const owner = connectAgentSocket(invocation.url, agentProtocols(tokens.alice), invocation.uuid);
  try {
    assert.equal(await owner.opened, true);
    await owner.turnDone();
    assert.ok(agentReplies(owner).some((text) => text.includes("TKT-RD-1042")));
  } finally {
    owner.close();
  }
});

test("矩阵 21 MCP 凭证：alice、bob 并发调用，各自只收到本人的数据，凭证指纹一一对应", async () => {
  await clearMcpCalls();
  const [alice, bob] = await Promise.all([
    v1Chat(keys.alice.secret, RD, `@agent 查询我的工单 ${tag}M21`),
    v1Chat(keys.bob.secret, FIN, `@agent 查询我的工单 ${tag}M21`),
  ]);
  assert.match(alice.data.textResponse, /TKT-RD-1042/);
  assert.doesNotMatch(alice.data.textResponse, /TKT-FIN-/);
  assert.match(bob.data.textResponse, /TKT-FIN-2088/);
  assert.doesNotMatch(bob.data.textResponse, /TKT-RD-/);
  const calls = (await mcpCalls("ticket_lookup")).filter((c) => c.method === "tools/call");
  for (const name of ["alice", "bob"]) {
    const mine = calls.filter((c) => c.identity.userId === String(ids[name]));
    assert.equal(mine.length, 1, name);
    assert.equal(mine[0].credentialFingerprint, fingerprint(mcpCredentialOf(name)));
  }
});

test("矩阵 22 MCP 写工具：alice 经 Web 需要确认（拒绝后不执行），经 CLI 被拒绝，都不产生副作用", async () => {
  const webMarker = `${tag}WEBW`;
  const session = await startWebAgent(tokens.alice, RD, `@agent 请给 TKT-RD-1042 添加评论 ${webMarker}`);
  try {
    const card = await session.next((m) => m.type === "toolApprovalRequest");
    assert.equal(card.allowAlwaysAllow, false);
    session.approve(card.requestId, false);
    await session.next(isToolStatus("ticket_comment", "approval_rejected"));
    await session.turnDone();
  } finally {
    session.close();
  }
  const cliMarker = `${tag}CLIW`;
  const cli = await runCli(["prompt", "-w", RD, `@agent 请给 TKT-RD-1042 添加评论 ${cliMarker}`], {
    apiKey: keys.alice.secret,
  });
  assert.equal(cli.code, 0, cli.stderr);
  assert.match(cli.stdout, /must be confirmed by the user in the AnythingLLM web app/);
  const comments = await mcpComments();
  for (const marker of [webMarker, cliMarker]) assert.equal(comments.some((c) => c.comment.includes(marker)), false, marker);
});

test("矩阵 23 MCP 调用记录：alice 与 bob 只能看到本人的记录，管理员看到全部", async () => {
  for (const name of ["alice", "bob"]) {
    const res = await toolCallLogs(tokens[name], { userId: ids[name === "alice" ? "bob" : "alice"], scope: "all" });
    assert.equal(res.status, 200);
    assert.equal(res.data.scope, "mine");
    assert.ok(res.data.logs.length > 0, name);
    assert.ok(res.data.logs.every((l) => l.userId === ids[name]), name);
  }
  const all = await toolCallLogs(adminToken);
  assert.equal(all.data.scope, "all");
  const users = new Set(all.data.logs.map((l) => l.userId));
  assert.ok(users.has(ids.alice) && users.has(ids.bob));
});

test("矩阵 24 MCP 管理与配置：alice 与 alice 的 key 都被拒绝；管理员读取的配置中没有凭证", async () => {
  // Web 的角色校验沿用上游约定返回 401；/v1 的权限分级返回 403
  for (const route of ["/mcp-servers/list", "/admin/mcp-credentials"])
    assert.ok([401, 403].includes((await api("GET", route, { token: tokens.alice })).status), route);
  assert.ok([401, 403].includes((await api("POST", "/mcp-servers/toggle", { token: tokens.alice, json: { name: "tickets" } })).status));
  assert.equal((await api("GET", "/v1/mcp-servers", { apiKey: keys.alice.secret })).status, 403);

  const config = await api("GET", "/v1/mcp-servers", { apiKey: adminKey.secret });
  assert.equal(config.status, 200);
  assert.ok(config.data.servers.some((s) => s.name === "tickets"));
  for (const name of ["alice", "bob"]) assert.equal(config.text.includes(mcpCredentialOf(name)), false);
  const overview = await api("GET", "/admin/mcp-credentials", { token: adminToken });
  for (const name of ["alice", "bob"]) assert.equal(overview.text.includes(mcpCredentialOf(name)), false);
});

test("矩阵 25 记忆：memory_enabled 为 false，alice 用不了记忆功能，也不能自行打开", async () => {
  const prefs = await api("GET", "/admin/system-preferences-for?labels=memory_enabled", { token: adminToken });
  assert.equal(prefs.data.settings.memory_enabled, "false");
  const memories = await api("GET", `/workspaces/${RD}/memories`, { token: tokens.alice });
  assert.equal(memories.status, 403);
  assert.match(memories.text, /Personalization is disabled/);
  const enable = await api("POST", "/admin/system-preferences", { token: tokens.alice, json: { memory_enabled: "true" } });
  assert.ok([401, 403].includes(enable.status), String(enable.status));
  const still = await api("GET", "/admin/system-preferences-for?labels=memory_enabled", { token: adminToken });
  assert.equal(still.data.settings.memory_enabled, "false");
});

test("矩阵 26 原件下载响应头：含 HTML 的 TXT 以附件下载并带 nosniff，浏览器不会渲染", async () => {
  const workspace = await tempWorkspace("html");
  const html = `<html><body><script>alert("${tag}")</script>HTML 暗号 HTML-${tag}</body></html>`;
  const { job } = await uploadAndEmbed(adminToken, workspace.slug, "页面.txt", html);
  const embedded = await waitForJob(adminToken, workspace.slug, job.id);
  const res = await apiBinary(originalPath(workspace.slug, embedded.targetDocId), { token: tokens.alice });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition"), /^attachment/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(res.headers.get("content-type"), /^text\/plain/);
  assert.match(res.headers.get("content-security-policy") ?? "", /sandbox/);
});

test("矩阵 27 路径穿越：docId 中含 ../ 的内容与原件请求被拒绝", async () => {
  for (const docId of ["../../storage/originals", "..%2F..%2Fanythingllm.db", "../../../etc/passwd"]) {
    assert.equal((await api("GET", contentPath(RD, docId), { token: tokens.alice })).status, 404, docId);
    assert.equal((await apiBinary(originalPath(RD, docId), { token: tokens.alice })).status, 404, docId);
  }
});
