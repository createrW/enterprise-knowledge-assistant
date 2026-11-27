// MCP 每用户凭证与部门工具授权（U14，Covers AE4）：
// 只读工单工具 ticket_lookup 由真实 agent 经 mock 模型触发（Web WebSocket、/v1、官方 CLI 三条路径）；
// 每次调用注入调用者本人的凭证，缺少凭证时不发出请求；部门未授权时没有该工具；
// 会话中途撤销授权或成员关系后，下一次调用被拒绝。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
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
  mockLog,
  mcpCalls,
  clearMcpCalls,
  mcpCredentialOf,
  startWebAgent,
  agentReplies,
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
const tag = nonce("mcp").replace(/[^a-z0-9]/gi, "");
const fingerprint = (credential) => crypto.createHash("sha256").update(credential).digest("hex").slice(0, 12);

let adminToken;
let adminKey;
let tokens = {};
let keys = {};
let ids = {};
let rd;
let fin;
let none;

async function setMembers(workspace, usernames) {
  await api("POST", `/admin/workspaces/${workspace.id}/update-users`, {
    token: adminToken,
    json: { userIds: usernames.map((u) => ids[u]) },
  });
}

async function allowServers(workspace, servers) {
  const res = await api("POST", `/workspace/${workspace.slug}/update`, {
    token: adminToken,
    json: { allowedMcpServers: servers },
  });
  assert.equal(res.status, 200, res.text);
}

/** 只看某个用户（按透传的身份头）发起的 ticket_lookup 调用。 */
async function lookupsBy(username) {
  return (await mcpCalls("ticket_lookup")).filter(
    (c) => c.method === "tools/call" && c.identity.userId === String(ids[username])
  );
}

before(async () => {
  adminToken = await login(USERS.admin);
  adminKey = await adminGenerateApiKey(adminToken, `e2e-mcp-admin-${tag}`);
  for (const name of ["alice", "bob"]) {
    tokens[name] = await login(USERS[name]);
    ids[name] = await userIdOf(adminToken, name);
    keys[name] = await adminGenerateApiKey(adminToken, `e2e-mcp-${name}-${tag}`, ids[name]);
  }
  ids.admin = await userIdOf(adminToken, USERS.admin.username);

  // 工单服务：新建，已存在则按期望配置更新。
  const created = await api("POST", "/v1/mcp-servers/new", { apiKey: adminKey.secret, json: { name: SERVER, config: SERVER_CONFIG } });
  if (created.status !== 200) {
    const updated = await api("POST", `/v1/mcp-servers/${SERVER}/update`, { apiKey: adminKey.secret, json: { config: SERVER_CONFIG } });
    assert.equal(updated.status, 200, updated.text);
  }
  const listed = await api("GET", "/v1/mcp-servers", { apiKey: adminKey.secret });
  assert.equal(listed.data.servers.find((s) => s.name === SERVER)?.running, true, listed.text);

  rd = await createWorkspace(adminToken, `e2e-mcp-rd-${tag}`);
  fin = await createWorkspace(adminToken, `e2e-mcp-fin-${tag}`);
  none = await createWorkspace(adminToken, `e2e-mcp-none-${tag}`);
  await setMembers(rd, ["alice"]);
  await setMembers(fin, ["bob"]);
  await setMembers(none, ["alice"]);
  await allowServers(rd, [SERVER]);
  await allowServers(fin, [SERVER]);

  // 管理员不配置凭证，用于验证缺少凭证时的行为。
  await api("DELETE", `/mcp-credentials/${SERVER}`, { token: adminToken });
  for (const name of ["alice", "bob"]) {
    const saved = await api("PUT", `/mcp-credentials/${SERVER}`, {
      token: tokens[name],
      json: { credential: mcpCredentialOf(name) },
    });
    assert.equal(saved.status, 200, saved.text);
  }
  await clearMcpCalls();
});

after(async () => {
  for (const workspace of [rd, fin, none]) if (workspace) await deleteWorkspace(adminToken, workspace.slug);
  for (const key of [adminKey, keys.alice, keys.bob]) if (key) await adminDeleteApiKey(adminToken, key.id);
});

test("凭证接口只写不回显：可设置、替换、删除本人的凭证；管理员只看到是否已配置", async () => {
  const secret = mcpCredentialOf("alice");
  const mine = await api("GET", "/mcp-credentials", { token: tokens.alice });
  assert.equal(mine.status, 200);
  assert.deepEqual(
    mine.data.servers.map(({ serverName, configured }) => [serverName, configured]),
    [[SERVER, true]]
  );
  assert.ok(!mine.text.includes(secret));

  const replaced = await api("PUT", `/mcp-credentials/${SERVER}`, { token: tokens.alice, json: { credential: secret } });
  assert.deepEqual(replaced.data, { configured: true, error: null });
  assert.ok(!replaced.text.includes(secret));

  const unknown = await api("PUT", "/mcp-credentials/no-such-service", { token: tokens.alice, json: { credential: "x" } });
  assert.equal(unknown.status, 404);
  const empty = await api("PUT", `/mcp-credentials/${SERVER}`, { token: tokens.bob, json: { credential: "   " } });
  assert.equal(empty.status, 400);

  // bob 删除只会删掉他自己的凭证；随后立即补回。
  const bobDeleted = await api("DELETE", `/mcp-credentials/${SERVER}`, { token: tokens.bob });
  assert.equal(bobDeleted.status, 200);
  const aliceStill = await api("GET", "/mcp-credentials", { token: tokens.alice });
  assert.equal(aliceStill.data.servers[0].configured, true);
  await api("PUT", `/mcp-credentials/${SERVER}`, { token: tokens.bob, json: { credential: mcpCredentialOf("bob") } });

  const overview = await api("GET", "/admin/mcp-credentials", { token: adminToken });
  assert.equal(overview.status, 200);
  const configured = overview.data.credentials.filter((c) => c.serverName === SERVER).map((c) => c.username);
  assert.ok(configured.includes("alice") && configured.includes("bob"));
  for (const name of ["alice", "bob"]) assert.ok(!overview.text.includes(mcpCredentialOf(name)));
  assert.equal((await api("GET", "/admin/mcp-credentials", { token: tokens.alice })).status, 401);
  assert.equal((await api("GET", "/mcp-credentials")).status, 401);
});

test("协议门禁（/v1）：真实 agent 经 mock 模型调用 ticket_lookup，并拿到本人的工单", async () => {
  const { status, data } = await v1Chat(keys.alice.secret, rd.slug, `@agent 查询我的工单 ${tag}`);
  assert.equal(status, 200, JSON.stringify(data));
  assert.match(data.textResponse, /TKT-RD-1042/);
  assert.doesNotMatch(data.textResponse, /TKT-FIN-/);
  const calls = await lookupsBy("alice");
  assert.ok(calls.length >= 1);
  assert.ok(calls.every((c) => c.holder === "alice" && c.credentialFingerprint === fingerprint(mcpCredentialOf("alice"))));
});

test("协议门禁（官方 CLI）：@agent 提问同样触发工具并输出本人的工单", async () => {
  const result = await runCli(["prompt", "-w", rd.slug, `@agent 查询我的工单 ${tag}`], { apiKey: keys.alice.secret });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /TKT-RD-1042/);
});

test("AE4：alice 与 bob 并发调用，mock MCP 收到的凭证与调用者一一对应，结果互不串扰", async () => {
  await clearMcpCalls();
  const asks = [
    ["alice", rd],
    ["bob", fin],
    ["alice", rd],
    ["bob", fin],
  ];
  const results = await Promise.all(
    asks.map(([name, workspace], i) => v1Chat(keys[name].secret, workspace.slug, `@agent 查询我的工单 ${tag}-${i}`))
  );
  results.forEach((res, i) => {
    const [name] = asks[i];
    assert.equal(res.status, 200, JSON.stringify(res.data));
    if (name === "alice") {
      assert.match(res.data.textResponse, /TKT-RD-/);
      assert.doesNotMatch(res.data.textResponse, /TKT-FIN-/);
    } else {
      assert.match(res.data.textResponse, /TKT-FIN-/);
      assert.doesNotMatch(res.data.textResponse, /TKT-RD-/);
    }
  });
  for (const name of ["alice", "bob"]) {
    const calls = await lookupsBy(name);
    assert.equal(calls.length, 2, `${name} 的调用次数`);
    assert.ok(calls.every((c) => c.holder === name && c.credentialFingerprint === fingerprint(mcpCredentialOf(name))));
  }
  // 聊天记录中没有凭证原文。
  const chats = await api("POST", "/system/workspace-chats", { token: adminToken, json: { offset: 0 } });
  for (const name of ["alice", "bob"]) assert.ok(!chats.text.includes(mcpCredentialOf(name)));
});

test("缺少凭证时以 credential_missing 失败，mock MCP 收不到任何调用", async () => {
  await clearMcpCalls();
  const { status, data } = await v1Chat(adminKey.secret, rd.slug, `@agent 查询我的工单 ${tag}`);
  assert.equal(status, 200, JSON.stringify(data));
  assert.match(data.textResponse, /needs the user's own credential for tickets/);
  assert.deepEqual(await lookupsBy("admin"), []);
});

test("部门未授权时 agent 的工具列表中没有该工具，也不会调用", async () => {
  await clearMcpCalls();
  const marker = `NOTOOL${tag}`;
  const { status, data } = await v1Chat(keys.alice.secret, none.slug, `@agent 查询我的工单 ${marker}`);
  assert.equal(status, 200, JSON.stringify(data));
  assert.doesNotMatch(data.textResponse, /TKT-/);
  const sent = (await mockLog("a", marker)).filter((e) => e.kind === "chat");
  assert.ok(sent.length >= 1);
  assert.ok(sent.every((e) => !e.tools.some((name) => name.endsWith("ticket_lookup"))), JSON.stringify(sent.map((e) => e.tools)));
  assert.deepEqual(await lookupsBy("alice"), []);
});

test("Web 会话：第一次调用成功；会话中途撤销部门授权或成员关系后，下一次调用被拒绝", async () => {
  await clearMcpCalls();
  const session = await startWebAgent(tokens.alice, rd.slug, `@agent 查询我的工单 ${tag}`);
  try {
    assert.equal(await session.opened, true);
    await session.turnDone();
    assert.ok(agentReplies(session).some((text) => text.includes("TKT-RD-1042")), JSON.stringify(agentReplies(session)));
    assert.equal((await lookupsBy("alice")).length, 1);

    await allowServers(rd, []);
    session.reply("再查一次我的工单");
    await session.turnDone();
    assert.ok(agentReplies(session).some((text) => text.includes("is not allowed to use tickets")));

    await allowServers(rd, [SERVER]);
    await setMembers(rd, []);
    session.reply("再查一次我的工单");
    await session.turnDone();
    assert.ok(agentReplies(session).some((text) => text.includes("no longer a member")));
    assert.equal((await lookupsBy("alice")).length, 1, "被拒绝的调用不应到达 mock MCP");
  } finally {
    session.close();
    await setMembers(rd, ["alice"]);
    await allowServers(rd, [SERVER]);
  }
});

test("配置与接口响应中 headers / env 的值都已遮蔽，凭证不出现在任何响应中", async () => {
  const v1 = await api("GET", "/v1/mcp-servers", { apiKey: adminKey.secret });
  const web = await api("GET", "/mcp-servers/list", { token: adminToken });
  for (const res of [v1, web]) {
    assert.equal(res.status, 200);
    for (const server of res.data.servers)
      for (const block of ["headers", "env"])
        for (const value of Object.values(server.config?.[block] ?? {})) assert.equal(value, "********");
    for (const name of ["alice", "bob"]) assert.ok(!res.text.includes(mcpCredentialOf(name)));
  }
});
