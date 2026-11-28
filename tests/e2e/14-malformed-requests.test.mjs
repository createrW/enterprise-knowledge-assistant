// 畸形请求（U2 / AE1）：从请求体取工作区的 /v1 路由收到无法解析或不是对象的请求体时返回 400，
// 进程不会因此退出。用一条在畸形请求之前建立的保活连接证明前后是同一个进程：
// 进程重启后旧连接必然断开，第二次请求就不可能复用它。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  BASE_URL,
  USERS,
  api,
  login,
  nonce,
  adminGenerateApiKey,
  adminDeleteApiKey,
  userIdOf,
} from "./lib/client.mjs";

const created = [];
let adminToken;
after(async () => {
  for (const id of created) await adminDeleteApiKey(adminToken, id);
});

/** 经指定保活 agent 发 GET 请求，返回状态码与该请求是否复用了已有连接。 */
function getVia(agent, route) {
  return new Promise((resolve, reject) => {
    const request = http.get(`${BASE_URL}/api${route}`, { agent }, (response) => {
      response.resume();
      response.on("end", () => resolve({ status: response.statusCode, reusedSocket: request.reusedSocket }));
    });
    request.setTimeout(10_000, () => request.destroy(new Error(`GET ${route} 超时`)));
    request.on("error", reject);
  });
}

const MALFORMED = [
  ["text/plain，正文不是 JSON", "text/plain", "x"],
  ["text/plain，正文为 null", "text/plain", "null"],
  ["text/plain，正文是 JSON 数组", "text/plain", '["rd"]'],
  ["application/json，非法 JSON", "application/json", "{bad"],
];

test("从请求体取工作区的 /v1 路由：畸形请求体返回 400，进程不退出", async () => {
  adminToken = await login(USERS.admin);
  const key = await adminGenerateApiKey(adminToken, nonce("alice-malformed"), await userIdOf(adminToken, "alice"));
  created.push(key.id);

  const witness = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const first = await getVia(witness, "/ping");
    assert.equal(first.status, 200);

    for (const [label, contentType, body] of MALFORMED) {
      const res = await api("POST", "/v1/openai/chat/completions", {
        apiKey: key.secret,
        headers: { "content-type": contentType },
        form: body,
      });
      assert.equal(res.status, 400, `${label}：应返回 400，实际 ${res.status} ${res.text}`);
      assert.equal(typeof res.data?.error, "string", `${label}：应返回 JSON 错误说明`);
      assert.doesNotMatch(res.text, /\.js:\d+/, `${label}：响应不应包含堆栈`);
    }

    const second = await getVia(witness, "/ping");
    assert.equal(second.status, 200, "畸形请求之后 /api/ping 应正常");
    assert.equal(second.reusedSocket, true, "应复用畸形请求之前建立的连接，说明进程没有重启");
  } finally {
    witness.destroy();
  }
});

test("格式正确的请求体照常处理：不属于自己的工作区仍返回 404", async () => {
  adminToken ??= await login(USERS.admin);
  const key = await adminGenerateApiKey(adminToken, nonce("alice-wellformed"), await userIdOf(adminToken, "alice"));
  created.push(key.id);
  const res = await api("POST", "/v1/openai/chat/completions", {
    apiKey: key.secret,
    json: { model: "finance", messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(res.status, 404, `alice 不属于财务部：${res.status} ${res.text}`);
});
