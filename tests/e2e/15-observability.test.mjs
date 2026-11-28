// 可观测（U9，KTD5 / KTD9）：每个请求在响应头中带服务端生成的关联 ID，同一个 ID 能在应用日志
// （JSON 行）中搜到；审计事件的元数据带关联 ID；调用方传入的 X-Request-Id 只作为 client_request_id；
// agent 的 WebSocket 每个连接一个关联 ID，连接里的日志沿用它。
// 应用日志由 env/bin/e2e 在主机侧跟随写入 CKB_APP_LOG（devbox 中没有 docker）。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import {
  api,
  login,
  USERS,
  nonce,
  userIdOf,
  adminGenerateApiKey,
  adminDeleteApiKey,
  runCli,
  startWebAgent,
  isToolStatus,
} from "./lib/client.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const APP_LOG = process.env.CKB_APP_LOG;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 应用日志中能解析为 JSON 的行；另返回不能解析的行，便于发现混入的非 JSON 输出。
 * fromOffset 为字节偏移：只看这之后追加的部分。
 */
function readLog(fromOffset = 0) {
  if (!APP_LOG || !existsSync(APP_LOG)) throw new Error("缺少应用日志 CKB_APP_LOG：请通过 env/bin/e2e 运行");
  const json = [];
  const other = [];
  for (const raw of readFileSync(APP_LOG).subarray(fromOffset).toString("utf8").split("\n")) {
    if (!raw.trim()) continue;
    try {
      json.push(JSON.parse(raw));
    } catch {
      other.push(raw);
    }
  }
  return { json, other };
}

/** 等待日志中出现满足条件的行（日志经 docker 跟随写入，有短暂延迟）。 */
async function waitForLog(predicate, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = readLog().json.filter(predicate);
    if (found.length) return found;
    await sleep(200);
  }
  const tail = readLog().json.slice(-5).map((l) => JSON.stringify(l));
  throw new Error(`应用日志中没有找到期望的行；最后 5 行：\n${tail.join("\n")}`);
}

const accessLine = (requestId) => (l) => l.message === "http_request" && l.request_id === requestId;

let adminToken;
let aliceToken;
let aliceId;
let aliceKey;
let since;
let logOffset;

before(async () => {
  since = new Date().toISOString();
  logOffset = APP_LOG && existsSync(APP_LOG) ? statSync(APP_LOG).size : 0;
  adminToken = await login(USERS.admin);
  aliceToken = await login(USERS.alice);
  aliceId = await userIdOf(adminToken, "alice");
  aliceKey = await adminGenerateApiKey(adminToken, nonce("obs"), aliceId);
});

after(async () => {
  if (aliceKey) await adminDeleteApiKey(adminToken, aliceKey.id);
});

test("Web 对话：响应头带关联 ID，访问日志中有同一 ID、路由模板与调用者", async () => {
  const res = await api("POST", "/workspace/rd/stream-chat", {
    token: aliceToken,
    json: { message: `值班交接口令是什么？ ${nonce("obs-web")}` },
  });
  assert.equal(res.status, 200);
  const id = res.headers.get("x-request-id");
  assert.match(id, UUID);
  const [line] = await waitForLog(accessLine(id));
  assert.equal(line.route, "/api/workspace/:slug/stream-chat");
  assert.equal(line.status, 200);
  assert.equal(line.entry, "web");
  assert.equal(line.user_id, aliceId);
  assert.ok(Number.isInteger(line.duration_ms));
  assert.equal(line.service, "backend");
});

test("/v1 对话：响应头带关联 ID，访问日志记为 api 入口；日志中没有 key 原文", async () => {
  const res = await api("POST", "/v1/workspace/rd/chat", {
    apiKey: aliceKey.secret,
    json: { message: `接口规范编号？ ${nonce("obs-v1")}`, mode: "chat" },
  });
  assert.equal(res.status, 200, res.text);
  const id = res.headers.get("x-request-id");
  assert.match(id, UUID);
  const [line] = await waitForLog(accessLine(id));
  assert.equal(line.route, "/api/v1/workspace/:slug/chat");
  assert.equal(line.entry, "api");
  assert.equal(line.user_id, aliceId);
  assert.ok(!readFileSync(APP_LOG, "utf8").includes(aliceKey.secret), "应用日志中出现了 API key 原文");
});

test("官方 CLI：请求由服务端生成关联 ID，应用日志中能按调用者与路由搜到", async () => {
  const startedAt = new Date().toISOString();
  const result = await runCli(["prompt", "-w", "rd", `值班？ ${nonce("obs-cli")}`], { apiKey: aliceKey.secret });
  assert.equal(result.code, 0, result.stderr);
  const lines = await waitForLog(
    (l) =>
      l.message === "http_request" &&
      l.time >= startedAt &&
      l.entry === "api" &&
      l.user_id === aliceId &&
      /^\/api\/v1\/workspace\/:slug\/(stream-)?chat$/.test(String(l.route))
  );
  assert.ok(lines.every((l) => UUID.test(l.request_id)));
  assert.equal(new Set(lines.map((l) => l.request_id)).size, lines.length, "每个请求的关联 ID 应各不相同");
});

test("调用方传入的 X-Request-Id 只作为 client_request_id 原样返回；不合法的被丢弃", async () => {
  const inbound = `e2e-client.${nonce("rid")}`;
  const res = await api("GET", "/v1/auth", { apiKey: aliceKey.secret, headers: { "x-request-id": inbound } });
  assert.equal(res.status, 200);
  const id = res.headers.get("x-request-id");
  assert.match(id, UUID);
  assert.notEqual(id, inbound);
  assert.equal(res.headers.get("x-client-request-id"), inbound);
  const [line] = await waitForLog(accessLine(id));
  assert.equal(line.client_request_id, inbound);

  const tooLong = await api("GET", "/v1/auth", { apiKey: aliceKey.secret, headers: { "x-request-id": "x".repeat(200) } });
  assert.equal(tooLong.headers.get("x-client-request-id"), null);
  const [longLine] = await waitForLog(accessLine(tooLong.headers.get("x-request-id")));
  assert.equal(longLine.client_request_id, undefined);
});

test("并发请求各自的日志行只带自己的关联 ID", async () => {
  const inbound = Array.from({ length: 8 }, (_, i) => `e2e-conc-${i}.${nonce("c")}`);
  const responses = await Promise.all(
    inbound.map((rid) => api("GET", "/v1/auth", { apiKey: aliceKey.secret, headers: { "x-request-id": rid } }))
  );
  for (const [i, res] of responses.entries()) {
    const id = res.headers.get("x-request-id");
    const [line] = await waitForLog(accessLine(id));
    assert.equal(line.client_request_id, inbound[i], "日志行的调用方 ID 与关联 ID 对应关系错乱");
  }
});

test("请求体解析失败的错误响应带关联 ID，与响应头一致", async () => {
  const res = await api("POST", "/v1/workspace/rd/chat", {
    apiKey: aliceKey.secret,
    headers: { "content-type": "application/json" },
    form: "{not json",
  });
  assert.equal(res.status, 400);
  assert.equal(res.data.requestId, res.headers.get("x-request-id"));
  assert.match(res.data.requestId, UUID);
});

test("审计事件的元数据带服务端关联 ID，不带调用方传入的 ID", async () => {
  const name = nonce("obs-audit");
  const inbound = `e2e-audit.${nonce("rid")}`;
  const res = await api("POST", "/admin/generate-api-key", {
    token: adminToken,
    json: { name },
    headers: { "x-request-id": inbound },
  });
  assert.equal(res.status, 200, res.text);
  try {
    const id = res.headers.get("x-request-id");
    const logs = await api("POST", "/system/event-logs", { token: adminToken, json: { offset: 0, limit: 50 } });
    const event = logs.data.logs.find(
      (l) => l.event === "api_key_created" && JSON.parse(l.metadata || "{}").name === name
    );
    assert.ok(event, "应有 api_key_created 事件");
    const metadata = JSON.parse(event.metadata);
    assert.equal(metadata.requestId, id);
    assert.ok(!event.metadata.includes(inbound), "审计事件中不应出现调用方传入的 ID");
  } finally {
    await adminDeleteApiKey(adminToken, res.data.apiKey.id);
  }
});

test("Agent WebSocket：每个连接一个关联 ID，连接内的日志沿用它", async () => {
  const startedAt = new Date().toISOString();
  const session = await startWebAgent(aliceToken, "rd", `@agent 查询我的工单 ${nonce("obs-ws")}`);
  try {
    assert.equal(await session.opened, true);
    await session.next(isToolStatus("ticket_lookup", "succeeded"));
    await session.turnDone();
  } finally {
    session.close();
  }
  const [closed] = await waitForLog(
    (l) => l.message === "agent_ws_closed" && l.time >= startedAt && l.user_id === aliceId
  );
  assert.match(closed.request_id, UUID);
  const sameConnection = readLog().json.filter((l) => l.request_id === closed.request_id);
  assert.ok(
    sameConnection.some((l) => l.message === "agent_ws_connected"),
    "连接建立与关闭应是同一个关联 ID"
  );
  assert.ok(
    sameConnection.length >= 3,
    `连接内的 agent 日志应沿用连接的关联 ID，只找到 ${sameConnection.length} 行`
  );
  assert.ok(sameConnection.every((l) => l.time >= startedAt));
});

test("本文件运行期间追加的应用日志都是 JSON 行", async () => {
  // 只看本文件开始之后追加的部分，其他文件运行期间的输出不影响这里的结论
  const { json: during, other } = readLog(logOffset);
  assert.ok(during.length > 10, `应有足够的日志行，实际 ${during.length}`);
  assert.deepEqual(other, [], `出现了非 JSON 行：\n${other.slice(0, 5).join("\n")}`);
  for (const line of during) {
    assert.equal(typeof line.level, "string");
    assert.ok(["backend", "collector", "bg-worker"].includes(line.service), JSON.stringify(line));
    if (line.service === "backend") assert.ok("request_id" in line, JSON.stringify(line));
  }
});
