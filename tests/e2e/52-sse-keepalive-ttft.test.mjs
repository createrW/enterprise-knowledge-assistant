// SSE 心跳（15s）与首字超时（TTFT 20s + errorKind="ttft_timeout"）端到端测试（改进项 1.3–1.5）。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  BASE_URL,
  api,
  login,
  USERS,
  nonce,
  userIdOf,
  createWorkspace,
  deleteWorkspace,
  withMockFaults,
  parseSse,
} from "./lib/client.mjs";

const A = { provider: "generic-openai", model: "ckb-alpha" };
const B = { provider: "litellm", model: "ckb-beta" };

const tag = nonce("ttft").replace(/[^a-z0-9]/gi, "");
let adminToken;
let aliceToken;
let ws;

before(async () => {
  adminToken = await login(USERS.admin);
  aliceToken = await login(USERS.alice);
  const aliceId = await userIdOf(adminToken, "alice");

  ws = await createWorkspace(adminToken, `e2e-ttft-${tag}`);
  await api("POST", `/admin/workspaces/${ws.id}/update-users`, {
    token: adminToken,
    json: { userIds: [aliceId] },
  });
  const saved = await api("POST", `/workspace/${ws.slug}/update`, {
    token: adminToken,
    json: {
      chatProvider: A.provider,
      chatModel: A.model,
      allowedModels: [A, B],
    },
  });
  assert.equal(saved.status, 200, saved.text);
});

after(async () => {
  if (ws) await deleteWorkspace(adminToken, ws.slug);
});

test("上游 25s 不出字时，SSE 发送 : keepalive 且在 ~20s 触发带 errorKind=ttft_timeout 的 abort", { timeout: 45_000 }, async () => {
  const marker = nonce("ttft-stall");
  await withMockFaults(
    "a",
    { target: "chat", delayMs: 25_000, match: marker },
    async () => {
      const t0 = Date.now();
      const res = await fetch(`${BASE_URL}/api/workspace/${ws.slug}/stream-chat`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${aliceToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ message: `测试首字超时 ${marker}`, model: A }),
        signal: AbortSignal.timeout(30_000),
      });
      assert.equal(res.status, 200);
      const rawText = await res.text();
      const elapsedMs = Date.now() - t0;

      assert.match(
        rawText,
        /^: keepalive$/m,
        `15s 时应向 SSE 客户端发送注释心跳；实际输出：\n${rawText.slice(0, 500)}`
      );
      assert.ok(
        elapsedMs >= 18_500 && elapsedMs < 24_500,
        `TTFT 守卫应在 ~20s 触发（实测 ${elapsedMs}ms），早于上游 25s 延迟`
      );

      const events = parseSse(rawText);
      const abortEvent = events.find((e) => e.type === "abort");
      assert.ok(abortEvent, `应收到 type=abort 事件；events=${JSON.stringify(events)}`);
      assert.equal(abortEvent.errorKind, "ttft_timeout");
      assert.match(String(abortEvent.error || ""), /first token/i);
    }
  );
});
