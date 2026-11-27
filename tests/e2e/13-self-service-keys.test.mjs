// 员工自助 API key（U6）：员工在个人设置中创建、吊销绑定自己的 key；secret 只显示一次。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, login, USERS, nonce, adminDeleteApiKey } from "./lib/client.mjs";

let aliceToken;
let bobToken;
let adminToken;
const cleanup = [];

before(async () => {
  [aliceToken, bobToken, adminToken] = await Promise.all([
    login(USERS.alice),
    login(USERS.bob),
    login(USERS.admin),
  ]);
});

after(async () => {
  for (const id of cleanup) await adminDeleteApiKey(adminToken, id);
});

async function createOwnKey(token, name = nonce("self")) {
  const res = await api("POST", "/user/api-keys/new", { token, json: { name } });
  assert.equal(res.status, 200, res.text);
  cleanup.push(res.data.apiKey.id);
  return res.data.apiKey;
}

test("alice 自助创建 key：只有创建响应里有 secret，之后列表只显示前缀；用它访问 /v1 的身份就是 alice", async () => {
  const apiKey = await createOwnKey(aliceToken);
  assert.ok(apiKey.secret);

  const listed = await api("GET", "/user/api-keys", { token: aliceToken });
  assert.equal(listed.status, 200);
  const row = listed.data.apiKeys.find((k) => k.id === apiKey.id);
  assert.equal(row.secretPrefix, apiKey.secret.slice(0, 8));
  assert.equal(listed.text.includes(apiKey.secret), false, "列表不应包含完整 secret");

  const workspaces = await api("GET", "/v1/workspaces", { apiKey: apiKey.secret });
  assert.deepEqual(
    workspaces.data.workspaces.map((w) => w.slug),
    ["rd"]
  );
});

test("alice 吊销自己的 key 后立即返回 403；不能吊销 bob 的 key（404）", async () => {
  const own = await createOwnKey(aliceToken);
  const bobs = await createOwnKey(bobToken);

  const denied = await api("DELETE", `/user/api-keys/${bobs.id}`, { token: aliceToken });
  assert.equal(denied.status, 404);
  assert.equal((await api("GET", "/v1/auth", { apiKey: bobs.secret })).status, 200, "bob 的 key 不受影响");

  assert.equal((await api("GET", "/v1/auth", { apiKey: own.secret })).status, 200);
  const revoked = await api("DELETE", `/user/api-keys/${own.id}`, { token: aliceToken });
  assert.equal(revoked.status, 200);
  assert.equal((await api("GET", "/v1/auth", { apiKey: own.secret })).status, 403);
});

test("管理员列表显示归属人；管理员吊销 alice 的 key 后该 key 返回 403", async () => {
  const own = await createOwnKey(aliceToken);
  const { data } = await api("GET", "/admin/api-keys", { token: adminToken });
  const row = data.apiKeys.find((k) => k.id === own.id);
  assert.equal(row.user.username, "alice");
  assert.equal(row.legacyDisabled, false);

  await adminDeleteApiKey(adminToken, own.id);
  assert.equal((await api("GET", "/v1/auth", { apiKey: own.secret })).status, 403);
});

test("普通员工不能访问管理员的 key 接口（沿用上游的 401 约定）", async () => {
  assert.equal((await api("GET", "/admin/api-keys", { token: aliceToken })).status, 401);
  assert.equal(
    (await api("POST", "/admin/generate-api-key", { token: aliceToken, json: { name: "x" } })).status,
    401
  );
  assert.equal(
    (await api("POST", "/admin/api-keys/1/assign-owner", { token: aliceToken, json: { userId: 2 } })).status,
    401
  );
});
