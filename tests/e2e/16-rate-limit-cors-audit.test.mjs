// U13（KTD17、KTD18、KTD26）：在真实应用栈上验证限流、跨域与文档访问审计。
// 端到端测试栈设置 TRUST_PROXY=1：每个限流场景使用专用的 X-Forwarded-For 地址（随机的 10.x.y.z）与一次性用户名，
// 不占用 devbox 的真实出口地址，之后运行的用例与脚本不受影响；地址每次运行随机生成，15 分钟内重跑也不会撞上旧计数。
// 需要不同启动配置的场景由 jest 覆盖：TRUST_PROXY=0 时伪造的地址无效、代理错配告警、CORS_ALLOWED_ORIGINS 名单。
// 密钥配置错误时拒绝启动由 tests/e2e/secrets-check.sh 在独立容器中验证。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import {
  api,
  apiBinary,
  login,
  USERS,
  BASE_URL,
  nonce,
  adminGenerateApiKey,
  adminDeleteApiKey,
  createWorkspace,
  deleteWorkspace,
  uploadAndEmbed,
  waitForJob,
  appLogOffset,
  waitForAppLog,
} from "./lib/client.mjs";
import { makePdf } from "./lib/pdf.mjs";
import { scrape, seriesValue } from "./lib/metrics.mjs";
import { request } from "../../scripts/lib/http.mjs";

const tag = nonce("rl").replace(/[^a-z0-9]/gi, "").toLowerCase();
const WRONG = "definitely-wrong-password";
let adminToken;
const cleanups = [];

const usedAddresses = new Set();
/** 本次运行中没用过的来源地址。 */
function freshAddress() {
  for (;;) {
    const address = `10.${randomInt(256)}.${randomInt(256)}.${1 + randomInt(254)}`;
    if (!usedAddresses.has(address)) {
      usedAddresses.add(address);
      return address;
    }
  }
}

const from = (address) => ({ "x-forwarded-for": address });
const loginFrom = (address, username, password) =>
  api("POST", "/request-token", { json: { username, password }, headers: from(address) });
const rateLimited = async (scope) => seriesValue(await scrape(), "ckb_rate_limited_total", { scope });

/** 管理员新建一名普通员工（临时），返回 { id, username, password }，结束时删除。 */
async function tempUser(prefix) {
  const username = `${prefix}${tag}`.slice(0, 40);
  const password = `Rl-${tag}-pass`;
  const created = await api("POST", "/admin/users/new", { token: adminToken, json: { username, password, role: "default" } });
  assert.equal(created.status, 200, created.text);
  const id = created.data.user.id;
  cleanups.push(() => api("DELETE", `/admin/user/${id}`, { token: adminToken }));
  return { id, username, password };
}

function assertRetryAfter(res, maxSeconds) {
  const seconds = Number(res.headers.get("retry-after"));
  assert.ok(seconds > 0 && seconds <= maxSeconds, `Retry-After 应在 1 到 ${maxSeconds} 秒之间，实际 ${seconds}`);
  assert.equal(res.data.retryAfterSeconds, seconds);
}

before(async () => {
  adminToken = await login(USERS.admin);
});

after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
});

// ---- 限流（KTD17） ----

test("同一来源加用户名 10 次失败后第 11 次返回 429、Retry-After 与 valid:false；中间成功的登录不计入；账号本身不被锁定", async () => {
  const user = await tempUser("rluser");
  const address = freshAddress();
  for (let i = 0; i < 9; i += 1) {
    const failed = await loginFrom(address, user.username, WRONG);
    assert.equal(failed.status, 200);
    assert.equal(failed.data.valid, false);
  }
  assert.equal((await loginFrom(address, user.username, user.password)).data.valid, true, "中间一次成功登录");
  assert.equal((await loginFrom(address, user.username, WRONG)).status, 200, "成功的登录不计入，这是第 10 次失败");

  const before = await rateLimited("login_user");
  const locked = await loginFrom(address, user.username, WRONG);
  assert.equal(locked.status, 429);
  assertRetryAfter(locked, 15 * 60);
  assert.equal(locked.data.valid, false);
  assert.equal(locked.data.token, null);
  assert.match(locked.data.message, /Too many failed login attempts/);
  // 被限流的来源上，正确口令同样被拒（限流在校验口令之前）
  assert.equal((await loginFrom(address, user.username, user.password)).status, 429);
  assert.equal(await rateLimited("login_user"), before + 2);

  // 不做按账号的硬锁定：换一个来源，同一账号用正确口令照常登录，攻击者无法把员工锁在门外
  assert.equal((await loginFrom(freshAddress(), user.username, user.password)).data.valid, true);
});

test("同一来源用不同用户名累计 50 次失败后返回 429", async () => {
  const address = freshAddress();
  for (let i = 0; i < 50; i += 1)
    assert.equal((await loginFrom(address, `ghost${tag}${i}`, WRONG)).status, 200, `第 ${i + 1} 次失败`);
  const locked = await loginFrom(address, `ghost${tag}last`, WRONG);
  assert.equal(locked.status, 429);
  assert.equal(locked.data.valid, false);
});

test("TRUST_PROXY=1：只信任最外层一跳代理之后的地址，伪造的左侧地址不改变计数的来源", async () => {
  const address = freshAddress();
  const username = `xff${tag}`;
  const forged = () => ({ "x-forwarded-for": `${freshAddress()}, ${address}` });
  for (let i = 0; i < 10; i += 1)
    assert.equal(
      (await api("POST", "/request-token", { json: { username, password: WRONG }, headers: forged() })).status,
      200
    );
  const locked = await api("POST", "/request-token", { json: { username, password: WRONG }, headers: forged() });
  assert.equal(locked.status, 429, "每次换一个伪造的左侧地址也没用");
});

test("/v1：所属用户被停用的 key（401）不计入；未知 key 30 次后返回 429；其他来源不受影响", async () => {
  const user = await tempUser("rlkey");
  const key = await adminGenerateApiKey(adminToken, `e2e-rl-${tag}`, user.id);
  cleanups.push(() => adminDeleteApiKey(adminToken, key.id));
  const address = freshAddress();
  const v1 = (secret, source = address) => api("GET", "/v1/auth", { apiKey: secret, headers: from(source) });

  await api("POST", `/admin/user/${user.id}`, { token: adminToken, json: { suspended: 1 } });
  for (let i = 0; i < 31; i += 1) assert.equal((await v1(key.secret)).status, 401, `停用用户的 key，第 ${i + 1} 次`);
  await api("POST", `/admin/user/${user.id}`, { token: adminToken, json: { suspended: 0 } });
  assert.equal((await v1(key.secret)).status, 200, "401 没有计入未知 key 的额度");

  for (let i = 0; i < 30; i += 1) assert.equal((await v1(`unknown-${tag}-${i}`)).status, 403, `未知 key，第 ${i + 1} 次`);
  const locked = await v1(`unknown-${tag}-last`);
  assert.equal(locked.status, 429);
  assertRetryAfter(locked, 5 * 60);
  assert.match(locked.data.error, /unknown API key/);
  assert.equal((await v1(key.secret, freshAddress())).status, 200, "其他来源的有效 key 不受影响");
});

test("口令恢复：同一来源 10 次失败后返回 429，响应仍是 success:false 与 message", async () => {
  const address = freshAddress();
  const recover = () =>
    api("POST", "/system/recover-account", {
      json: { username: `nobody${tag}`, recoveryCodes: ["a", "b"] },
      headers: from(address),
    });
  for (let i = 0; i < 10; i += 1) assert.equal((await recover()).status, 400, `第 ${i + 1} 次失败`);
  const locked = await recover();
  assert.equal(locked.status, 429);
  assert.equal(locked.data.success, false);
  assert.match(locked.data.message, /Too many attempts/);
});

test("邀请码：查询与接受共用一份额度，10 次无效邀请码后返回 429；其他来源的有效邀请照常接受", async () => {
  const address = freshAddress();
  for (let i = 0; i < 10; i += 1) {
    const res = await api("GET", `/invite/guess-${tag}-${i}`, { headers: from(address) });
    assert.equal(res.status, 200);
    assert.equal(res.data.invite, null);
  }
  const checked = await api("GET", `/invite/guess-${tag}-last`, { headers: from(address) });
  assert.equal(checked.status, 429);
  assert.equal(checked.data.invite, null);
  assert.match(checked.data.error, /Too many attempts/);

  const created = await api("POST", "/admin/invite/new", { token: adminToken, json: { workspaceIds: [] } });
  assert.equal(created.status, 200, created.text);
  const { code } = created.data.invite;
  const newUser = { username: `invitee${tag}`.slice(0, 40), password: `Inv-${tag}-pass` };
  const blocked = await api("POST", `/invite/${code}`, { json: newUser, headers: from(address) });
  assert.equal(blocked.status, 429, "同一来源接受邀请也被限流");
  const accepted = await api("POST", `/invite/${code}`, { json: newUser, headers: from(freshAddress()) });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.success, true, accepted.text);
  const { data } = await api("GET", "/admin/users", { token: adminToken });
  const invitee = data.users.find((u) => u.username === newUser.username);
  if (invitee) cleanups.push(() => api("DELETE", `/admin/user/${invitee.id}`, { token: adminToken }));
});

test("测试栈信任一跳代理，没有代理错配：ckb_proxy_misconfig 为 0", async () => {
  assert.equal(seriesValue(await scrape(), "ckb_proxy_misconfig"), 0);
});

// ---- 跨域（KTD18） ----

const EVIL = "https://evil.example";
const PARTNER = "https://partner.example";
const preflightHeaders = (origin) => ({
  origin,
  "access-control-request-method": "POST",
  "access-control-request-headers": "content-type,authorization",
});

test("未设置 CORS_ALLOWED_ORIGINS：/api 的响应与预检都没有跨域头，网页与 /v1 的流式聊天也没有", async () => {
  const ping = await request(`${BASE_URL}/api/ping`, { headers: { origin: EVIL } });
  assert.equal(ping.status, 200);
  assert.equal(ping.headers.get("access-control-allow-origin"), null);
  const preflight = await request(`${BASE_URL}/api/request-token`, { method: "OPTIONS", headers: preflightHeaders(EVIL) });
  assert.equal(preflight.headers.get("access-control-allow-origin"), null);
  const authed = await api("GET", "/admin/users", { token: adminToken, headers: { origin: EVIL } });
  assert.equal(authed.status, 200);
  assert.equal(authed.headers.get("access-control-allow-origin"), null, "其他网站的脚本读不到带会话的响应");

  // 上游的流式响应原本各自写死了通配符跨域头，绕过全局策略
  const workspace = await createWorkspace(adminToken, `e2e-cors-${tag}`);
  cleanups.push(() => deleteWorkspace(adminToken, workspace.slug));
  const adminKey = await adminGenerateApiKey(adminToken, `e2e-cors-${tag}`);
  cleanups.push(() => adminDeleteApiKey(adminToken, adminKey.id));
  const message = { message: `cors ${tag}`, mode: "chat" };
  const webStream = await api("POST", `/workspace/${workspace.slug}/stream-chat`, {
    token: adminToken,
    json: message,
    headers: { origin: EVIL },
  });
  assert.equal(webStream.status, 200, webStream.text.slice(0, 300));
  assert.equal(webStream.headers.get("access-control-allow-origin"), null, "网页的流式聊天");
  const v1Stream = await api("POST", `/v1/workspace/${workspace.slug}/stream-chat`, {
    apiKey: adminKey.secret,
    json: message,
    headers: { origin: EVIL },
  });
  assert.equal(v1Stream.status, 200, v1Stream.text.slice(0, 300));
  assert.equal(v1Stream.headers.get("access-control-allow-origin"), null, "/v1 的流式聊天");
});

test("嵌入组件：跨域头照常返回，来源仍由嵌入配置自己的白名单把关", async () => {
  const workspace = await createWorkspace(adminToken, `e2e-embed-${tag}`);
  cleanups.push(() => deleteWorkspace(adminToken, workspace.slug));
  const created = await api("POST", "/embeds/new", {
    token: adminToken,
    json: { workspace_id: workspace.id, chat_mode: "chat", allowlist_domains: [PARTNER] },
  });
  assert.equal(created.status, 200, created.text);
  const { embed } = created.data;
  assert.ok(embed?.uuid, created.text);
  cleanups.push(() => api("DELETE", `/embed/${embed.id}`, { token: adminToken }));

  const chatUrl = `${BASE_URL}/api/embed/${embed.uuid}/stream-chat`;
  const preflight = await request(chatUrl, { method: "OPTIONS", headers: preflightHeaders(PARTNER) });
  assert.equal(preflight.headers.get("access-control-allow-origin"), PARTNER);

  const body = JSON.stringify({ sessionId: randomUUID(), message: `embed ${tag}` });
  const post = (origin) =>
    request(chatUrl, { method: "POST", headers: { origin, "content-type": "application/json" }, body, timeoutMs: 60_000 });
  const allowed = await post(PARTNER);
  assert.equal(allowed.status, 200, allowed.text.slice(0, 300));
  // 嵌入组件的流式响应沿用上游的通配符跨域头：它本来就在其他网站上运行，来源由嵌入白名单把关
  assert.ok(allowed.headers.get("access-control-allow-origin"), "嵌入组件的响应带跨域头");
  const denied = await post(EVIL);
  assert.equal(denied.status, 401, "不在嵌入白名单中的来源被嵌入配置拒绝");
});

// ---- 文档访问审计（KTD26） ----

test("10 分钟内查看同一文档 3 次只记一条，下载原件 2 次记两条；/v1 的查看单独记，带 key 前缀；同时写入结构化日志", async () => {
  const reader = await tempUser("audit");
  const workspace = await createWorkspace(adminToken, `e2e-audit-${tag}`);
  cleanups.push(() => deleteWorkspace(adminToken, workspace.slug));
  await api("POST", `/admin/workspaces/${workspace.id}/update-users`, { token: adminToken, json: { userIds: [reader.id] } });
  const title = `审计样本${tag}.pdf`;
  const { job } = await uploadAndEmbed(adminToken, workspace.slug, title, makePdf([[`AUDIT${tag} page one`]]));
  assert.equal((await waitForJob(adminToken, workspace.slug, job.id)).status, "succeeded");
  const ws = await api("GET", `/workspace/${workspace.slug}`, { token: adminToken });
  const { docId } = ws.data.workspace.documents[0];
  const key = await adminGenerateApiKey(adminToken, `e2e-audit-${tag}`, reader.id);
  cleanups.push(() => adminDeleteApiKey(adminToken, key.id));
  const readerToken = await login(reader);

  const documentPath = `/workspace/${workspace.slug}/documents/${encodeURIComponent(docId)}`;
  const logOffset = appLogOffset();
  const requestIds = new Set();
  for (let i = 0; i < 3; i += 1) {
    const viewed = await api("GET", `${documentPath}/content`, { token: readerToken });
    assert.equal(viewed.status, 200, viewed.text);
    requestIds.add(viewed.headers.get("x-request-id"));
  }
  for (let i = 0; i < 2; i += 1) {
    const downloaded = await apiBinary(`${documentPath}/original`, { token: readerToken });
    assert.equal(downloaded.status, 200);
    requestIds.add(downloaded.headers.get("x-request-id"));
  }
  for (let i = 0; i < 2; i += 1) {
    const viewed = await api("GET", `/v1${documentPath}/content`, { apiKey: key.secret });
    assert.equal(viewed.status, 200, viewed.text);
    requestIds.add(viewed.headers.get("x-request-id"));
  }

  const { data } = await api("POST", "/system/event-logs", { token: adminToken, json: { offset: 0, limit: 200 } });
  const events = data.logs
    .filter((log) => ["document_content_viewed", "document_original_downloaded"].includes(log.event))
    .map((log) => ({ ...log, metadata: typeof log.metadata === "string" ? JSON.parse(log.metadata) : log.metadata }))
    .filter((log) => log.metadata?.docId === docId);
  const webViews = events.filter((e) => e.event === "document_content_viewed" && e.metadata.surface === "web");
  const v1Views = events.filter((e) => e.event === "document_content_viewed" && e.metadata.surface === "v1");
  const downloads = events.filter((e) => e.event === "document_original_downloaded");
  assert.equal(webViews.length, 1, "网页上 3 次查看合并为一条");
  assert.equal(downloads.length, 2, "原件下载每次都记");
  assert.equal(v1Views.length, 1, "经 /v1 的查看单独记一条，2 次合并为一条");
  for (const event of events) {
    assert.equal(event.user.username, reader.username);
    assert.equal(event.metadata.username, reader.username);
    assert.equal(event.metadata.workspace, workspace.slug);
    assert.equal(event.metadata.workspaceName, workspace.name);
    assert.equal(event.metadata.document, title);
    assert.ok(requestIds.has(event.metadata.requestId), `关联 ID 应来自对应请求的 X-Request-Id：${event.metadata.requestId}`);
  }
  assert.equal(v1Views[0].metadata.apiKeyPrefix, key.secret.slice(0, 8), "key 前缀是明文的前 8 个字符");
  assert.equal(JSON.stringify(events).includes(key.secret), false, "审计中只有 key 前缀，没有 key 本身");

  const logged = await waitForAppLog((line) => line.message === "document_access" && line.docId === docId, {
    fromOffset: logOffset,
  });
  assert.ok(logged.some((line) => line.kind === "original_download" && line.eventLogged === true));
});
