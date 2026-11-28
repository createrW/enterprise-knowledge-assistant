// API key 绑定用户（U4）：在真实应用栈上验证 key 的归属、哈希存储与状态码语义。
// 401：key 有效但不能代表一个可用用户（停用等）；403：未知、已吊销、或随用户删除的 key。
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { api, login, USERS, adminDeleteApiKey, nonce, appLogOffset, readAppLog } from "./lib/client.mjs";

let adminToken;
let users;

before(async () => {
  adminToken = await login(USERS.admin);
  const { data } = await api("GET", "/admin/users", { token: adminToken });
  users = Object.fromEntries(data.users.map((u) => [u.username, u]));
});

async function issueKey(userId, name = nonce("key")) {
  const { status, data } = await api("POST", "/admin/generate-api-key", {
    token: adminToken,
    json: { name, userId },
  });
  assert.equal(status, 200, JSON.stringify(data));
  assert.ok(data.apiKey?.secret, "创建响应应包含一次性明文 secret");
  return data.apiKey;
}

async function v1AuthStatus(secret) {
  return (await api("GET", "/v1/auth", { apiKey: secret })).status;
}

async function listKeys() {
  const { data } = await api("GET", "/admin/api-keys", { token: adminToken });
  return data.apiKeys;
}

test("管理员为 alice 代发的 key：明文只出现在创建响应中，列表只显示前缀、归属人与签发人", async () => {
  const apiKey = await issueKey(users.alice.id);
  try {
    assert.equal(apiKey.userId, users.alice.id);
    assert.equal(apiKey.createdBy, users[USERS.admin.username].id);
    assert.equal(apiKey.secretPrefix, apiKey.secret.slice(0, 8));
    assert.equal(apiKey.secretHash, undefined);

    const row = (await listKeys()).find((k) => k.id === apiKey.id);
    assert.ok(row, "管理员列表中应能看到该 key");
    assert.equal("secret" in row, false, "列表不应包含 secret 字段");
    assert.equal("secretHash" in row, false, "列表不应包含哈希");
    assert.equal(row.user.username, "alice");
    assert.equal(row.createdBy.username, USERS.admin.username);
    assert.equal(JSON.stringify(row).includes(apiKey.secret), false);

    assert.equal(await v1AuthStatus(apiKey.secret), 200);
  } finally {
    await adminDeleteApiKey(adminToken, apiKey.id);
  }
});

test("代发给不存在的用户返回 400，不创建 key", async () => {
  const before = (await listKeys()).length;
  const { status, data } = await api("POST", "/admin/generate-api-key", {
    token: adminToken,
    json: { name: nonce("ghost"), userId: 999999 },
  });
  assert.equal(status, 400);
  assert.equal(data.apiKey, null);
  assert.equal((await listKeys()).length, before);
});

test("用户被停用后其 key 返回 401，恢复后重新可用", async () => {
  const apiKey = await issueKey(users.bob.id);
  const setSuspended = (value) =>
    api("POST", `/admin/user/${users.bob.id}`, { token: adminToken, json: { suspended: value } });
  try {
    assert.equal(await v1AuthStatus(apiKey.secret), 200);
    await setSuspended(1);
    assert.equal(await v1AuthStatus(apiKey.secret), 401);
  } finally {
    await setSuspended(0);
  }
  try {
    assert.equal(await v1AuthStatus(apiKey.secret), 200);
  } finally {
    await adminDeleteApiKey(adminToken, apiKey.id);
  }
});

test("吊销后的 key 与未知 key 一样返回 403", async () => {
  const apiKey = await issueKey(users.alice.id);
  assert.equal(await v1AuthStatus(apiKey.secret), 200);
  await adminDeleteApiKey(adminToken, apiKey.id);
  assert.equal(await v1AuthStatus(apiKey.secret), 403);
  assert.equal(await v1AuthStatus("not-a-real-key"), 403);
});

test("删除用户时其 key 随之级联删除，再请求返回 403", async () => {
  const username = `tmp-u4-${Date.now().toString(36)}`;
  const created = await api("POST", "/admin/users/new", {
    token: adminToken,
    json: { username, password: `Tmp-${nonce("pw")}`, role: "default" },
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const tmpUser = created.data.user;

  const apiKey = await issueKey(tmpUser.id);
  assert.equal(await v1AuthStatus(apiKey.secret), 200);

  const deleted = await api("DELETE", `/admin/user/${tmpUser.id}`, { token: adminToken });
  assert.equal(deleted.status, 200);
  assert.equal(await v1AuthStatus(apiKey.secret), 403);
  assert.equal((await listKeys()).some((k) => k.id === apiKey.id), false, "key 应已随用户删除");
});

// spec-debug：同一把新 key 的并发请求读到的 lastUsedAt 都是旧值，鉴权后各自“顺手”记录使用时间。
// 修复前这些写入在 SQLite 上因锁升级冲突约四分之一失败（"Timed out during query execution"），
// 请求进行中 key 被吊销时还会报“记录不存在”。修复后只写一次，任何情况下都不记错误。
test("同一把新 key 的并发请求都通过鉴权，使用时间被记录，应用日志中没有记录失败", async () => {
  const offset = appLogOffset();
  const requestIds = [];
  for (let round = 0; round < 6; round += 1) {
    const key = await issueKey(users.alice.id);
    try {
      const responses = await Promise.all(
        Array.from({ length: 8 }, () => api("GET", "/v1/auth", { apiKey: key.secret }))
      );
      assert.deepEqual(
        responses.map((r) => r.status),
        Array(8).fill(200)
      );
      requestIds.push(...responses.map((r) => r.headers.get("x-request-id")));
      // 偶数轮等使用时间落库后再吊销；奇数轮立即吊销，覆盖“记录还在排队时 key 被删”
      if (round % 2 === 0) {
        let lastUsedAt = null;
        for (let i = 0; i < 25 && !lastUsedAt; i += 1) {
          lastUsedAt = (await listKeys()).find((k) => k.id === key.id)?.lastUsedAt ?? null;
          if (!lastUsedAt) await new Promise((resolve) => setTimeout(resolve, 200));
        }
        assert.ok(lastUsedAt, "并发请求之后应记录最近使用时间");
      }
    } finally {
      await adminDeleteApiKey(adminToken, key.id);
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const failures = readAppLog(offset).json.filter(
    (l) => requestIds.includes(l.request_id) && /FAILED TO UPDATE API KEY USAGE|prisma:error/.test(l.message)
  );
  assert.deepEqual(
    failures.map((l) => l.message.slice(0, 160)),
    []
  );
});
