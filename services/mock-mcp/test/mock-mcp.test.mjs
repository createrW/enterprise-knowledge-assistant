// Mock MCP 工单服务：凭证决定能看到谁的工单；写工具只在启用时出现；
// 检查接口只记录凭证指纹与身份头；不同凭证并发调用互不串扰。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DATASETS, createMockMcp, fingerprint } from "../server.mjs";

const TEST_TOKEN = "mock-test-token";
const CREDENTIALS = { "cred-alice-secret": "alice", "cred-bob-secret": "bob" };

async function start({ enableWrite = false } = {}) {
  const mock = createMockMcp({ port: 0, testToken: TEST_TOKEN, credentials: CREDENTIALS, enableWrite });
  await new Promise((resolve) => mock.httpServer.listen(0, "127.0.0.1", resolve));
  const { port } = mock.httpServer.address();
  return { ...mock, base: `http://127.0.0.1:${port}` };
}

async function connect(base, headers = {}) {
  const client = new Client({ name: "mock-mcp-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } }));
  return client;
}

const asBearer = (credential) => ({ Authorization: `Bearer ${credential}` });
const parse = (result) => JSON.parse(result.content[0].text);
const ids = (owner) => DATASETS[owner].map((t) => t.id).sort();

async function inspect(base, path, { token = TEST_TOKEN, method = "GET" } = {}) {
  const res = await fetch(`${base}${path}`, { method, headers: token ? { "x-mock-token": token } : {} });
  return { status: res.status, body: await res.json() };
}

let mock;
before(async () => {
  mock = await start();
});
after(() => mock.httpServer.close());

test("有效凭证只能查到本人的工单；换成另一用户的凭证查到的是那个用户的工单", async () => {
  const alice = await connect(mock.base, asBearer("cred-alice-secret"));
  const mine = parse(await alice.callTool({ name: "ticket_lookup", arguments: {} }));
  assert.equal(mine.owner, "alice");
  assert.deepEqual(mine.tickets.map((t) => t.id).sort(), ids("alice"));

  const bob = await connect(mock.base, asBearer("cred-bob-secret"));
  const theirs = parse(await bob.callTool({ name: "ticket_lookup", arguments: { status: "open" } }));
  assert.equal(theirs.owner, "bob");
  assert.ok(theirs.tickets.every((t) => t.id.startsWith("TKT-FIN-") && t.status === "open"));
  await Promise.all([alice.close(), bob.close()]);
});

test("不带凭证或凭证无效时返回工具错误", async () => {
  for (const headers of [{}, asBearer("not-a-credential"), { Authorization: "Basic cred-alice-secret" }]) {
    const client = await connect(mock.base, headers);
    const result = await client.callTool({ name: "ticket_lookup", arguments: {} });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /未授权/);
    await client.close();
  }
});

test("只读工具带 readOnlyHint；写工具未启用时不出现在工具列表中", async () => {
  const client = await connect(mock.base, asBearer("cred-alice-secret"));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ["ticket_lookup"]);
  assert.equal(tools[0].annotations.readOnlyHint, true);
  const result = await client.callTool({ name: "ticket_comment", arguments: { ticketId: "TKT-RD-1042", comment: "x" } });
  assert.equal(result.isError, true);
  assert.deepEqual((await inspect(mock.base, "/__comments")).body.comments, []);
  await client.close();
});

test("启用写工具后，它只能给本人的工单追加评论，并产生可检查的副作用", async () => {
  const writable = await start({ enableWrite: true });
  try {
    const client = await connect(writable.base, asBearer("cred-alice-secret"));
    const { tools } = await client.listTools();
    const comment = tools.find((t) => t.name === "ticket_comment");
    assert.equal(comment.annotations.readOnlyHint, false);

    const ok = parse(await client.callTool({ name: "ticket_comment", arguments: { ticketId: "TKT-RD-1042", comment: "已跟进" } }));
    assert.equal(ok.author, "alice");
    const foreign = await client.callTool({ name: "ticket_comment", arguments: { ticketId: "TKT-FIN-2088", comment: "越权" } });
    assert.equal(foreign.isError, true);
    const { comments } = (await inspect(writable.base, "/__comments")).body;
    assert.deepEqual(comments.map((c) => [c.ticketId, c.author]), [["TKT-RD-1042", "alice"]]);
    await client.close();
  } finally {
    writable.httpServer.close();
  }
});

test("/__calls 需要测试令牌，只记录凭证指纹和透传的身份头，不含凭证原文", async () => {
  await inspect(mock.base, "/__calls", { method: "DELETE" });
  const client = await connect(mock.base, {
    ...asBearer("cred-bob-secret"),
    "X-AnythingLLM-User-Id": "3",
    "X-AnythingLLM-Workspace-Slug": "finance",
  });
  await client.callTool({ name: "ticket_lookup", arguments: { keyword: "报销" } });
  await client.close();

  assert.equal((await inspect(mock.base, "/__calls", { token: null })).status, 401);
  assert.equal((await inspect(mock.base, "/__calls", { token: "wrong" })).status, 401);
  const { body } = await inspect(mock.base, "/__calls?tool=ticket_lookup");
  assert.equal(body.calls.length, 1);
  const [call] = body.calls;
  assert.equal(call.method, "tools/call");
  assert.deepEqual(call.arguments, { keyword: "报销" });
  assert.equal(call.credentialFingerprint, fingerprint("cred-bob-secret"));
  assert.equal(call.holder, "bob");
  assert.deepEqual(call.identity, { userId: "3", workspaceSlug: "finance" });
  const all = JSON.stringify((await inspect(mock.base, "/__calls")).body);
  assert.ok(!all.includes("cred-bob-secret"), "调用记录中出现了凭证原文");
});

test("不同凭证交错并发调用时，各自的响应互不串扰", async () => {
  await fetch(`${mock.base}/__faults`, {
    method: "POST",
    headers: { "x-mock-token": TEST_TOKEN, "content-type": "application/json" },
    body: JSON.stringify({ delayMs: 30 }),
  });
  try {
    const clients = await Promise.all(
      ["cred-alice-secret", "cred-bob-secret", "cred-alice-secret", "cred-bob-secret"].map((c) => connect(mock.base, asBearer(c)))
    );
    const results = await Promise.all(
      clients.flatMap((client) => [0, 1].map(() => client.callTool({ name: "ticket_lookup", arguments: {} })))
    );
    const owners = results.map((r) => parse(r).owner);
    assert.deepEqual(owners, ["alice", "alice", "bob", "bob", "alice", "alice", "bob", "bob"]);
    for (const [i, result] of results.entries()) {
      const expected = owners[i] === "alice" ? "TKT-RD-" : "TKT-FIN-";
      assert.ok(parse(result).tickets.every((t) => t.id.startsWith(expected)));
    }
    await Promise.all(clients.map((c) => c.close()));
  } finally {
    await inspect(mock.base, "/__faults", { method: "DELETE" });
  }
});

test("注入的故障让下一次调用返回工具错误，之后恢复", async () => {
  await fetch(`${mock.base}/__faults`, {
    method: "POST",
    headers: { "x-mock-token": TEST_TOKEN, "content-type": "application/json" },
    body: JSON.stringify({ failNext: 1 }),
  });
  const client = await connect(mock.base, asBearer("cred-alice-secret"));
  const failed = await client.callTool({ name: "ticket_lookup", arguments: {} });
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /暂时不可用/);
  const recovered = await client.callTool({ name: "ticket_lookup", arguments: {} });
  assert.equal(parse(recovered).owner, "alice");
  await client.close();
});
