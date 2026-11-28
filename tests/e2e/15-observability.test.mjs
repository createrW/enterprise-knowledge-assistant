// 可观测（U9、U10，KTD5 至 KTD9）：每个请求在响应头中带服务端生成的关联 ID，同一个 ID 能在应用日志
// （JSON 行）中搜到；审计事件的元数据带关联 ID；调用方传入的 X-Request-Id 只作为 client_request_id；
// agent 的 WebSocket 每个连接一个关联 ID，连接里的日志沿用它。
// 应用日志由 env/bin/e2e 在主机侧跟随写入 CKB_APP_LOG（devbox 中没有 docker）。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  appLogOffset,
  readAppLog,
  waitForAppLog,
  createWorkspace,
  deleteWorkspace,
  uploadAndEmbed,
  waitForJob,
  withMockFaults,
} from "./lib/client.mjs";
import { request } from "../../scripts/lib/http.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const APP_LOG = process.env.CKB_APP_LOG;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const accessLine = (requestId) => (l) => l.message === "http_request" && l.request_id === requestId;

let adminToken;
let aliceToken;
let aliceId;
let aliceKey;
let since;
let logOffset;

before(async () => {
  since = new Date().toISOString();
  logOffset = appLogOffset();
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
  const [line] = await waitForAppLog(accessLine(id));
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
  const [line] = await waitForAppLog(accessLine(id));
  assert.equal(line.route, "/api/v1/workspace/:slug/chat");
  assert.equal(line.entry, "api");
  assert.equal(line.user_id, aliceId);
  assert.ok(!readFileSync(APP_LOG, "utf8").includes(aliceKey.secret), "应用日志中出现了 API key 原文");
});

test("官方 CLI：请求由服务端生成关联 ID，应用日志中能按调用者与路由搜到", async () => {
  const startedAt = new Date().toISOString();
  const result = await runCli(["prompt", "-w", "rd", `值班？ ${nonce("obs-cli")}`], { apiKey: aliceKey.secret });
  assert.equal(result.code, 0, result.stderr);
  const lines = await waitForAppLog(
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
  const [line] = await waitForAppLog(accessLine(id));
  assert.equal(line.client_request_id, inbound);

  const tooLong = await api("GET", "/v1/auth", { apiKey: aliceKey.secret, headers: { "x-request-id": "x".repeat(200) } });
  assert.equal(tooLong.headers.get("x-client-request-id"), null);
  const [longLine] = await waitForAppLog(accessLine(tooLong.headers.get("x-request-id")));
  assert.equal(longLine.client_request_id, undefined);
});

test("并发请求各自的日志行只带自己的关联 ID", async () => {
  const inbound = Array.from({ length: 8 }, (_, i) => `e2e-conc-${i}.${nonce("c")}`);
  const responses = await Promise.all(
    inbound.map((rid) => api("GET", "/v1/auth", { apiKey: aliceKey.secret, headers: { "x-request-id": rid } }))
  );
  for (const [i, res] of responses.entries()) {
    const id = res.headers.get("x-request-id");
    const [line] = await waitForAppLog(accessLine(id));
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
  const [closed] = await waitForAppLog(
    (l) => l.message === "agent_ws_closed" && l.time >= startedAt && l.user_id === aliceId
  );
  assert.match(closed.request_id, UUID);
  const sameConnection = readAppLog().json.filter((l) => l.request_id === closed.request_id);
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
  const { json: during, other } = readAppLog(logOffset);
  assert.ok(during.length > 10, `应有足够的日志行，实际 ${during.length}`);
  assert.deepEqual(other, [], `出现了非 JSON 行：\n${other.slice(0, 5).join("\n")}`);
  for (const line of during) {
    assert.equal(typeof line.level, "string");
    assert.ok(["backend", "collector", "bg-worker"].includes(line.service), JSON.stringify(line));
    if (line.service === "backend") assert.ok("request_id" in line, JSON.stringify(line));
  }
});

// ---- U10：指标（KTD6）与就绪检查（KTD8） ----

const METRICS_URL = process.env.CKB_METRICS_URL || "http://anythingllm:9464/metrics";

/** 抓取内部指标端点（只在内网可达），返回原始文本。 */
async function scrape(token = process.env.CKB_METRICS_TOKEN) {
  if (!token) throw new Error("缺少 CKB_METRICS_TOKEN：请通过 env/bin/e2e 运行");
  const res = await request(METRICS_URL, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200, res.text.slice(0, 200));
  return res.text;
}

/** 文本格式中某个序列的值：按名称与标签子集匹配，多条匹配时求和。 */
function seriesValue(text, name, labels = {}) {
  let total = 0;
  for (const line of text.split("\n")) {
    if (!line.startsWith(`${name}{`) && !line.startsWith(`${name} `)) continue;
    const labelPart = line.startsWith(`${name}{`) ? line.slice(name.length + 1, line.indexOf("}")) : "";
    const actual = Object.fromEntries(
      [...labelPart.matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g)].map((m) => [m[1], m[2]])
    );
    if (Object.entries(labels).every(([key, value]) => actual[key] === value))
      total += Number(line.slice(line.lastIndexOf(" ") + 1));
  }
  return total;
}

/** 某个指标所有序列使用的标签名。 */
function labelNames(text, name) {
  const names = new Set();
  for (const line of text.split("\n"))
    if (line.startsWith(`${name}{`))
      for (const m of line.slice(name.length + 1, line.indexOf("}")).matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="/g)) names.add(m[1]);
  return [...names].sort();
}

test("指标端点只在内网提供并要求令牌，能抓到附录 B 的关键序列", async () => {
  assert.equal((await request(METRICS_URL)).status, 401);
  assert.equal((await request(METRICS_URL, { headers: { authorization: "Bearer wrong" } })).status, 401);
  const text = await scrape();
  for (const name of [
    "ckb_http_requests_total",
    "ckb_http_request_duration_seconds",
    "ckb_authz_denials_total",
    "ckb_auth_failures_total",
    "ckb_index_jobs",
    "ckb_index_job_oldest_queued_seconds",
    "ckb_index_job_attempts_total",
    "ckb_index_job_duration_seconds",
    "ckb_llm_requests_total",
    "ckb_llm_request_duration_seconds",
    "ckb_llm_tokens_total",
    "ckb_retrieval_duration_seconds",
    "ckb_retrieval_results",
    "ckb_tool_calls_total",
    "ckb_tool_call_duration_seconds",
    "ckb_ready",
    "ckb_unhandled_errors_total",
    "ckb_db_busy_retries_total",
  ])
    assert.match(text, new RegExp(`^# TYPE ${name} `, "m"), `缺少指标 ${name}`);
  assert.match(text, /^process_cpu_user_seconds_total /m, "缺少 Node 进程默认指标");
  assert.equal(seriesValue(text, "ckb_ready"), 1);
});

test("一次成功的对话后，模型调用、延迟与检索指标增加", async () => {
  const labels = { provider: "generic-openai", model: "ckb-alpha" };
  const before = await scrape();
  const res = await api("POST", "/workspace/rd/stream-chat", {
    token: aliceToken,
    json: { message: `值班交接口令是什么？ ${nonce("obs-llm")}` },
  });
  assert.equal(res.status, 200);
  const after = await scrape();
  assert.ok(
    seriesValue(after, "ckb_llm_requests_total", { ...labels, outcome: "success" }) >
      seriesValue(before, "ckb_llm_requests_total", { ...labels, outcome: "success" })
  );
  assert.ok(
    seriesValue(after, "ckb_llm_request_duration_seconds_count", labels) >
      seriesValue(before, "ckb_llm_request_duration_seconds_count", labels)
  );
  assert.ok(
    seriesValue(after, "ckb_llm_tokens_total", { ...labels, direction: "input" }) >
      seriesValue(before, "ckb_llm_tokens_total", { ...labels, direction: "input" })
  );
  assert.ok(
    seriesValue(after, "ckb_retrieval_duration_seconds_count", { mode: "vector" }) >
      seriesValue(before, "ckb_retrieval_duration_seconds_count", { mode: "vector" })
  );
  assert.ok(
    seriesValue(after, "ckb_http_requests_total", {
      method: "POST",
      route: "/api/workspace/:slug/stream-chat",
      status_class: "2xx",
    }) >
      seriesValue(before, "ckb_http_requests_total", {
        method: "POST",
        route: "/api/workspace/:slug/stream-chat",
        status_class: "2xx",
      })
  );
});

test("越权访问其他部门与登录失败都被计数，标签不含用户标识", async () => {
  const bobId = await userIdOf(adminToken, "bob");
  const bobKey = await adminGenerateApiKey(adminToken, nonce("obs-bob"), bobId);
  const bobToken = await login(USERS.bob);
  try {
    const before = await scrape();
    assert.equal((await api("GET", "/v1/workspace/rd", { apiKey: bobKey.secret })).status, 404);
    assert.equal(
      (await api("POST", "/workspace/rd/stream-chat", { token: bobToken, json: { message: "hi" } })).status,
      404
    );
    const failed = await api("POST", "/request-token", {
      json: { username: "bob", password: "definitely-wrong-password" },
    });
    assert.equal(failed.data?.valid, false);
    const after = await scrape();
    const delta = (name, labels) => seriesValue(after, name, labels) - seriesValue(before, name, labels);
    assert.ok(delta("ckb_authz_denials_total", { surface: "v1", reason: "workspace_not_visible" }) >= 1);
    assert.ok(delta("ckb_authz_denials_total", { surface: "web", reason: "workspace_not_visible" }) >= 1);
    assert.ok(delta("ckb_auth_failures_total", { kind: "login", reason: "invalid_password" }) >= 1);
    assert.deepEqual(labelNames(after, "ckb_authz_denials_total"), ["reason", "surface"]);
    assert.deepEqual(labelNames(after, "ckb_auth_failures_total"), ["kind", "reason"]);
    for (const secretish of [String(bobId), "bob", bobKey.secret])
      assert.doesNotMatch(
        after.split("\n").filter((l) => l.startsWith("ckb_auth")).join("\n"),
        new RegExp(`"${secretish}"`),
        "指标标签中不应出现用户标识"
      );
  } finally {
    await adminDeleteApiKey(adminToken, bobKey.id);
  }
});

test("/api/ready 返回 200，响应中只有布尔值", async () => {
  const res = await api("GET", "/ready");
  assert.equal(res.status, 200);
  assert.equal(res.data.ready, true);
  // U10 的三项加上 U11 的租约与启动任务
  assert.deepEqual(Object.keys(res.data.checks).sort(), ["boot", "database", "indexWorker", "lease", "vectorDb"]);
  for (const value of Object.values(res.data.checks)) assert.equal(value, true);
});

test("索引任务持续处理 15 秒期间，/api/ready 一直为 200，积压指标显示处理中的任务", { timeout: 120_000 }, async () => {
  const marker = nonce("OBS-SLOW").toUpperCase();
  const workspace = await createWorkspace(adminToken, nonce("obs-ready"));
  const attempt = { operation: "embed", outcome: "succeeded" };
  const before = await scrape();
  try {
    await withMockFaults("a", { target: "embeddings", delayMs: 15_000, match: marker }, async () => {
      const { job } = await uploadAndEmbed(adminToken, workspace.slug, "slow.txt", `就绪检查测试文档 ${marker}`);
      await waitForJob(adminToken, workspace.slug, job.id, (j) => j.status === "processing", 30_000);
      const metricsText = await scrape();
      assert.ok(seriesValue(metricsText, "ckb_index_jobs", { status: "processing" }) >= 1);
      const statuses = [];
      for (let i = 0; i < 15; i += 1) {
        statuses.push((await api("GET", "/ready")).status);
        await sleep(1_000);
      }
      assert.deepEqual([...new Set(statuses)], [200], `就绪检查在处理期间变化：${statuses.join(",")}`);
      const done = await waitForJob(adminToken, workspace.slug, job.id, undefined, 60_000);
      assert.equal(done.status, "succeeded");
    });
    // 这次成功的尝试计入尝试次数与耗时（耗时样本至少 15 秒）
    const after = await scrape();
    assert.ok(
      seriesValue(after, "ckb_index_job_attempts_total", attempt) >
        seriesValue(before, "ckb_index_job_attempts_total", attempt)
    );
    const slow = { operation: "embed", le: "10" };
    assert.equal(
      seriesValue(after, "ckb_index_job_duration_seconds_bucket", slow) -
        seriesValue(before, "ckb_index_job_duration_seconds_bucket", slow),
      0,
      "15 秒的尝试不应落在 10 秒以内的桶里"
    );
    assert.ok(
      seriesValue(after, "ckb_index_job_duration_seconds_count", { operation: "embed" }) >
        seriesValue(before, "ckb_index_job_duration_seconds_count", { operation: "embed" })
    );
  } finally {
    await deleteWorkspace(adminToken, workspace.slug);
  }
});
