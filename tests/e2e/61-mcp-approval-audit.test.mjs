// MCP 写操作确认、调用审计与 agent WebSocket 握手（U15，Covers AE8）：
// 非只读工具 ticket_comment 在 Web 中先出确认卡，确认后才执行；在 /v1 与官方 CLI 中直接记为 approval_required；
// 每次调用留下一条审计记录（本人只读自己的，管理员读全部）；
// invocation 的 WebSocket 只接受发起者本人的会话 JWT（经子协议传递，不进 URL）。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  api,
  login,
  USERS,
  nonce,
  userIdOf,
  adminGenerateApiKey,
  adminDeleteApiKey,
  createWorkspace,
  deleteWorkspace,
  v1Chat,
  runCli,
  mcpCalls,
  mcpComments,
  mcpFaults,
  clearMcpFaults,
  mcpCredentialOf,
  startWebAgent,
  webAgentInvocation,
  connectAgentSocket,
  agentProtocols,
  agentReplies,
  isToolStatus,
  toolCallLogs,
  v1ToolCallLogs,
} from "./lib/client.mjs";

const SERVER = "tickets";
const SERVER_CONFIG = {
  type: "streamable",
  url: "http://mock-mcp:8090/mcp",
  anythingllm: {
    credential: { mode: "per_user", header: "Authorization", scheme: "Bearer" },
    readOnlyTools: ["ticket_lookup"],
    forwardIdentity: ["user.id", "workspace.slug"],
  },
};
const LOOKUP = "ticket_lookup";
const COMMENT = "ticket_comment";
const NEEDS_WEB = /must be confirmed by the user in the AnythingLLM web app/;
const tag = nonce("u15").replace(/[^a-z0-9]/gi, "");

let adminToken;
let adminKey;
const tokens = {};
const keys = {};
const ids = {};
let rd;
let fin;

// mock 模型：含“评论”且不含“工单”时调用 ticket_comment（ticketId 取问题中的编号），含“工单”时调用 ticket_lookup。
const commentAsk = (marker, extra = "") => `@agent 请给 TKT-RD-1042 添加评论 ${marker}${extra}`;
const lookupAsk = (marker) => `@agent 查询我的工单 ${marker}`;

const commentsWith = async (marker) => (await mcpComments()).filter((c) => c.comment.includes(marker));
const commentCallsWith = async (marker) =>
  (await mcpCalls(COMMENT)).filter((c) => c.method === "tools/call" && JSON.stringify(c.arguments).includes(marker));

/** 本人视角下，参数中含 marker 的那条记录。 */
async function logWith(token, toolName, marker) {
  const { status, data } = await toolCallLogs(token, { scope: "mine" });
  assert.equal(status, 200);
  return data.logs.find((l) => l.toolName === toolName && String(l.arguments).includes(marker)) ?? null;
}

const ownTotal = async (token) => (await toolCallLogs(token, { scope: "mine" })).data.total;

before(async () => {
  adminToken = await login(USERS.admin);
  adminKey = await adminGenerateApiKey(adminToken, `e2e-u15-admin-${tag}`);
  ids.admin = await userIdOf(adminToken, USERS.admin.username);
  for (const name of ["alice", "bob"]) {
    tokens[name] = await login(USERS[name]);
    ids[name] = await userIdOf(adminToken, name);
    keys[name] = await adminGenerateApiKey(adminToken, `e2e-u15-${name}-${tag}`, ids[name]);
  }

  const created = await api("POST", "/v1/mcp-servers/new", { apiKey: adminKey.secret, json: { name: SERVER, config: SERVER_CONFIG } });
  if (created.status !== 200) {
    const updated = await api("POST", `/v1/mcp-servers/${SERVER}/update`, { apiKey: adminKey.secret, json: { config: SERVER_CONFIG } });
    assert.equal(updated.status, 200, updated.text);
  }

  rd = await createWorkspace(adminToken, `e2e-u15-rd-${tag}`);
  fin = await createWorkspace(adminToken, `e2e-u15-fin-${tag}`);
  for (const [workspace, name] of [
    [rd, "alice"],
    [fin, "bob"],
  ]) {
    await api("POST", `/admin/workspaces/${workspace.id}/update-users`, { token: adminToken, json: { userIds: [ids[name]] } });
    const allowed = await api("POST", `/workspace/${workspace.slug}/update`, {
      token: adminToken,
      json: { allowedMcpServers: [SERVER] },
    });
    assert.equal(allowed.status, 200, allowed.text);
    const saved = await api("PUT", `/mcp-credentials/${SERVER}`, { token: tokens[name], json: { credential: mcpCredentialOf(name) } });
    assert.equal(saved.status, 200, saved.text);
  }
  await clearMcpFaults();
});

after(async () => {
  await clearMcpFaults();
  for (const workspace of [rd, fin]) if (workspace) await deleteWorkspace(adminToken, workspace.slug);
  for (const key of [adminKey, keys.alice, keys.bob]) if (key) await adminDeleteApiKey(adminToken, key.id);
});

test("AE8 Web：非只读工具先出确认卡（没有“始终允许”），确认后才执行，记为 succeeded 且标记经过确认", async () => {
  const marker = `OK${tag}`;
  const session = await startWebAgent(tokens.alice, rd.slug, commentAsk(marker));
  try {
    assert.equal(await session.opened, true);
    await session.next(isToolStatus(COMMENT, "awaiting_approval"));
    const card = await session.next((m) => m.type === "toolApprovalRequest");
    assert.equal(card.skillName, `${SERVER}:${COMMENT}`);
    assert.equal(card.allowAlwaysAllow, false);
    assert.equal(card.payload.ticketId, "TKT-RD-1042");
    assert.match(card.payload.comment, new RegExp(marker));
    assert.deepEqual(await commentCallsWith(marker), [], "确认之前不应调用");

    session.approve(card.requestId, true);
    // 服务端结算后先发回执（网页以它为准显示“已批准”），再开始执行
    const ack = await session.next((m) => m.type === "toolApprovalAck" && m.requestId === card.requestId);
    assert.deepEqual([ack.approved, ack.reason], [true, "approved"]);
    await session.next(isToolStatus(COMMENT, "running"));
    const done = await session.next(isToolStatus(COMMENT, "succeeded"));
    assert.equal(done.content.approved, true);
    assert.ok(Number.isFinite(done.content.durationMs));
    await session.turnDone();
  } finally {
    session.close();
  }
  const comments = await commentsWith(marker);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].author, "alice");
  assert.equal(comments[0].ticketId, "TKT-RD-1042");
  const log = await logWith(tokens.alice, COMMENT, marker);
  assert.ok(log, "应有审计记录");
  assert.equal(log.status, "succeeded");
  assert.equal(log.approved, true);
  assert.equal(log.channel, "web");
  assert.equal(log.userId, ids.alice);
  assert.ok(Number.isFinite(log.durationMs));
});

test("AE8 Web：拒绝后记为 approval_rejected，mock MCP 收不到任何调用", async () => {
  const marker = `NO${tag}`;
  const session = await startWebAgent(tokens.alice, rd.slug, commentAsk(marker));
  try {
    const card = await session.next((m) => m.type === "toolApprovalRequest");
    session.approve(card.requestId, false);
    const ack = await session.next((m) => m.type === "toolApprovalAck" && m.requestId === card.requestId);
    assert.deepEqual([ack.approved, ack.reason], [false, "rejected"]);
    const rejected = await session.next(isToolStatus(COMMENT, "approval_rejected"));
    assert.equal(rejected.content.approved, false);
    await session.turnDone();
    assert.ok(agentReplies(session).some((text) => /did not approve/.test(text)), JSON.stringify(agentReplies(session)));
  } finally {
    session.close();
  }
  assert.deepEqual(await commentCallsWith(marker), []);
  assert.deepEqual(await commentsWith(marker), []);
  const log = await logWith(tokens.alice, COMMENT, marker);
  assert.equal(log.status, "approval_rejected");
  assert.equal(log.approved, false);
});

test("KTD15 握手：URL 不含 JWT；不带 JWT、他人的或伪造的 JWT 被拒（4401），且不影响本人随后连接", async () => {
  const invocation = await webAgentInvocation(tokens.alice, rd.slug, lookupAsk(`HS${tag}`));
  assert.ok(!invocation.url.includes(tokens.alice));
  assert.doesNotMatch(invocation.url, /eyJ/);

  const intruders = {
    "不带子协议": null,
    "只有协议名": ["anythingllm.jwt"],
    "bob 的 JWT": agentProtocols(tokens.bob),
    "伪造的 JWT": agentProtocols(`${tokens.alice.slice(0, -2)}xx`),
  };
  for (const [label, protocols] of Object.entries(intruders)) {
    const socket = connectAgentSocket(invocation.url, protocols, invocation.uuid);
    const ended = await socket.ended;
    assert.equal(ended.code, 4401, label);
    assert.deepEqual(socket.messages, [], `${label} 不应收到任何会话消息`);
  }

  const owner = connectAgentSocket(invocation.url, agentProtocols(tokens.alice), invocation.uuid);
  try {
    assert.equal(await owner.opened, true);
    assert.equal(owner.socket.protocol, "anythingllm.jwt", "服务端只回显协议名，不回显令牌");
    await owner.turnDone();
    assert.ok(agentReplies(owner).some((text) => text.includes("TKT-RD-1042")), JSON.stringify(agentReplies(owner)));
  } finally {
    owner.close();
  }
});

test("/v1 与官方 CLI：非只读工具直接记为 approval_required，不产生任何副作用", async () => {
  const v1Marker = `V1${tag}`;
  const res = await v1Chat(keys.alice.secret, rd.slug, commentAsk(v1Marker));
  assert.equal(res.status, 200, res.text);
  assert.match(res.data.textResponse, NEEDS_WEB);

  const cliMarker = `CLI${tag}`;
  const cli = await runCli(["prompt", "-w", rd.slug, commentAsk(cliMarker)], { apiKey: keys.alice.secret });
  assert.equal(cli.code, 0, cli.stderr);
  assert.match(cli.stdout, NEEDS_WEB);

  for (const marker of [v1Marker, cliMarker]) {
    assert.deepEqual(await commentCallsWith(marker), [], marker);
    assert.deepEqual(await commentsWith(marker), [], marker);
    const log = await logWith(tokens.alice, COMMENT, marker);
    assert.equal(log.status, "approval_required", marker);
    assert.equal(log.channel, "api");
    assert.equal(log.approved, false);
    assert.ok(log.apiKeyPrefix && keys.alice.secret.startsWith(log.apiKeyPrefix), "记录调用所用 key 的前缀");
  }
});

test("只读工具：不弹确认卡，成功后记录调用和耗时", async () => {
  const before = await ownTotal(tokens.alice);
  const session = await startWebAgent(tokens.alice, rd.slug, lookupAsk(`RO${tag}`));
  try {
    await session.next(isToolStatus(LOOKUP, "running"));
    const done = await session.next(isToolStatus(LOOKUP, "succeeded"));
    assert.equal(done.content.approved, false);
    await session.turnDone();
    assert.ok(!session.messages.some((m) => m.type === "toolApprovalRequest" || isToolStatus(LOOKUP, "awaiting_approval")(m)));
  } finally {
    session.close();
  }
  const { data } = await toolCallLogs(tokens.alice, { scope: "mine" });
  assert.equal(data.total, before + 1);
  const [log] = data.logs;
  assert.equal(log.toolName, LOOKUP);
  assert.equal(log.status, "succeeded");
  assert.equal(log.channel, "web");
  assert.equal(log.approved, false);
  assert.ok(Number.isFinite(log.durationMs) && log.durationMs >= 0);
  assert.match(log.resultPreview, /TKT-RD-1042/);
  assert.doesNotMatch(log.resultPreview, /TKT-FIN-/);
});

test("mock 工具返回错误时记为 failed，状态卡带上错误信息", async () => {
  await mcpFaults({ failNext: 1 });
  try {
    const session = await startWebAgent(tokens.alice, rd.slug, lookupAsk(`ERR${tag}`));
    try {
      const failed = await session.next(isToolStatus(LOOKUP, "failed"));
      assert.match(failed.content.error, /工单系统暂时不可用/);
      await session.turnDone();
    } finally {
      session.close();
    }
  } finally {
    await clearMcpFaults();
  }
  const { data } = await toolCallLogs(tokens.alice, { scope: "mine", status: "failed" });
  assert.equal(data.logs[0].toolName, LOOKUP);
  assert.match(data.logs[0].error, /工单系统暂时不可用/);
  assert.ok(data.logs.every((l) => l.status === "failed"));
});

test("脱敏：确认卡、状态卡与审计记录都遮蔽参数和结果中凭证样式的内容", async () => {
  const marker = `RED${tag}`;
  const secret = `sk-live-${tag}`;
  const session = await startWebAgent(tokens.alice, rd.slug, commentAsk(marker, ` Bearer ${secret}`));
  try {
    const card = await session.next((m) => m.type === "toolApprovalRequest");
    assert.ok(!JSON.stringify(card).includes(secret));
    assert.match(card.payload.comment, /Bearer \*{8}/);
    session.approve(card.requestId, true);
    await session.next(isToolStatus(COMMENT, "succeeded"));
    await session.turnDone();
    const statusCards = session.messages.filter((m) => m.type === "toolCallStatus");
    assert.ok(statusCards.length >= 2 && !JSON.stringify(statusCards).includes(secret));
  } finally {
    session.close();
  }
  // 工具收到的是原文（脱敏只作用于展示与审计）。
  assert.match((await commentsWith(marker))[0].comment, new RegExp(secret));
  const log = await logWith(tokens.alice, COMMENT, marker);
  assert.ok(!JSON.stringify(log).includes(secret), JSON.stringify(log));
  assert.match(log.arguments, /Bearer \*{8}/);
  assert.match(log.resultPreview, /Bearer \*{8}/);
});

test("调用记录接口：alice 只看到自己的，bob 读不到 alice 的，管理员看到全部并可按用户、状态筛选", async () => {
  const bobAsk = await v1Chat(keys.bob.secret, fin.slug, lookupAsk(`BOB${tag}`));
  assert.equal(bobAsk.status, 200, bobAsk.text);

  const alice = await toolCallLogs(tokens.alice);
  assert.equal(alice.status, 200);
  assert.equal(alice.data.scope, "mine");
  assert.equal(alice.data.pageSize, 50);
  assert.ok(alice.data.total > 0);
  assert.ok(alice.data.logs.every((l) => l.userId === ids.alice));
  assert.ok(alice.data.logs.every((l) => !("username" in l)), "员工视图不带用户名");
  const aliceAsksForBob = await toolCallLogs(tokens.alice, { userId: ids.bob, scope: "all" });
  assert.ok(aliceAsksForBob.data.logs.every((l) => l.userId === ids.alice));

  const bob = await toolCallLogs(tokens.bob, { userId: ids.alice });
  assert.ok(bob.data.logs.length > 0);
  assert.ok(bob.data.logs.every((l) => l.userId === ids.bob));

  const admin = await toolCallLogs(adminToken);
  assert.equal(admin.data.scope, "all");
  const seen = new Set(admin.data.logs.map((l) => l.userId));
  assert.ok(seen.has(ids.alice) && seen.has(ids.bob));
  assert.ok(admin.data.logs.some((l) => l.userId === ids.alice && l.username === "alice"));
  const onlyAlice = await toolCallLogs(adminToken, { userId: ids.alice });
  assert.ok(onlyAlice.data.logs.length > 0 && onlyAlice.data.logs.every((l) => l.userId === ids.alice));
  const required = await toolCallLogs(adminToken, { status: "approval_required" });
  assert.ok(required.data.logs.length > 0 && required.data.logs.every((l) => l.status === "approval_required"));
  const adminOwn = await toolCallLogs(adminToken, { scope: "mine" });
  assert.equal(adminOwn.data.scope, "mine");
  assert.ok(adminOwn.data.logs.every((l) => l.userId === ids.admin));

  assert.equal((await toolCallLogs(null)).status, 401);
});

test("/v1 调用记录：员工的 key 只读到本人的记录，管理员的 key 读到全部并可筛选，与 Web 端看到的一致", async () => {
  const alice = await v1ToolCallLogs(keys.alice.secret);
  assert.equal(alice.status, 200, alice.text);
  assert.equal(alice.data.scope, "mine");
  assert.ok(alice.data.total > 0);
  assert.ok(alice.data.logs.every((l) => l.userId === ids.alice));
  assert.ok(alice.data.logs.every((l) => !("username" in l)), "员工视图不带用户名");
  const web = await toolCallLogs(tokens.alice);
  assert.deepEqual(
    alice.data.logs.map((l) => l.id),
    web.data.logs.map((l) => l.id),
    "同一个用户经 /v1 与 Web 读到同一批记录"
  );
  const aliceAsksForBob = await v1ToolCallLogs(keys.alice.secret, { userId: ids.bob, scope: "all" });
  assert.equal(aliceAsksForBob.data.scope, "mine");
  assert.ok(aliceAsksForBob.data.logs.every((l) => l.userId === ids.alice));

  const bob = await v1ToolCallLogs(keys.bob.secret, { userId: ids.alice });
  assert.ok(bob.data.logs.length > 0 && bob.data.logs.every((l) => l.userId === ids.bob));

  const admin = await v1ToolCallLogs(adminKey.secret);
  assert.equal(admin.data.scope, "all");
  const seen = new Set(admin.data.logs.map((l) => l.userId));
  assert.ok(seen.has(ids.alice) && seen.has(ids.bob));
  assert.ok(admin.data.logs.some((l) => l.userId === ids.alice && l.username === "alice"));
  const required = await v1ToolCallLogs(adminKey.secret, { userId: ids.alice, status: "approval_required" });
  assert.ok(required.data.logs.length > 0);
  assert.ok(required.data.logs.every((l) => l.userId === ids.alice && l.status === "approval_required" && l.apiKeyPrefix));
  const adminOwn = await v1ToolCallLogs(adminKey.secret, { scope: "mine" });
  assert.equal(adminOwn.data.scope, "mine");
  assert.ok(adminOwn.data.logs.every((l) => l.userId === ids.admin));
  const garbage = await v1ToolCallLogs(adminKey.secret, { userId: "abc" });
  assert.equal(garbage.status, 200);
  assert.equal(garbage.data.total, 0);

  assert.equal((await v1ToolCallLogs("not-a-key")).status, 403);
  assert.equal((await api("GET", "/v1/tool-call-logs")).status, 403);
});

test("确认超时：记为 approval_timeout 且不执行；员工重新发起后确认即可执行", { timeout: 300_000 }, async () => {
  const marker = `TO${tag}`;
  const session = await startWebAgent(tokens.alice, rd.slug, commentAsk(marker));
  try {
    const card = await session.next((m) => m.type === "toolApprovalRequest");
    assert.equal(card.timeoutMs, 120_000);
    await session.next(isToolStatus(COMMENT, "approval_timeout"), card.timeoutMs + 30_000);
    await session.turnDone();
    assert.ok(agentReplies(session).some((text) => /did not confirm .* in time/.test(text)), JSON.stringify(agentReplies(session)));
    assert.deepEqual(await commentCallsWith(marker), []);
    assert.equal((await logWith(tokens.alice, COMMENT, marker)).status, "approval_timeout");

    // 同一会话里重新发起：出现新的确认卡，确认后执行。
    session.reply(commentAsk(marker).replace("@agent ", ""));
    const again = await session.next((m) => m.type === "toolApprovalRequest");
    assert.notEqual(again.requestId, card.requestId);
    session.approve(again.requestId, true);
    await session.next(isToolStatus(COMMENT, "succeeded"));
    await session.turnDone();
  } finally {
    session.close();
  }
  assert.equal((await commentsWith(marker)).length, 1);
});
