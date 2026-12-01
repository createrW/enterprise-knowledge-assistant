// Anthropic provider 端到端验证（Claude 官方 API 协议 + TTFT 指标）：
// 临时工作区白名单设为 [ckb-alpha, claude-sonnet-4-6, claude-opus-4-6]。
// 断言：选 sonnet/opus 时请求落到 mock-llm-c 且 model 字段正确；Web 与 /v1 流式均正常；
// /metrics 出现带 provider="anthropic" 的 ckb_llm_ttft_seconds；未授权的 claude-haiku-4-5 返回 403。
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
  webStreamChat,
  v1Chat,
  parseSse,
  summarizeChatEvents,
  mockLog,
} from "./lib/client.mjs";
import { scrape, seriesValue } from "./lib/metrics.mjs";

const A = { provider: "generic-openai", model: "ckb-alpha" };
const SONNET = { provider: "anthropic", model: "claude-sonnet-4-6" };
const OPUS = { provider: "anthropic", model: "claude-opus-4-6" };
const HAIKU = { provider: "anthropic", model: "claude-haiku-4-5" };

const tag = nonce("claude").replace(/[^a-z0-9]/gi, "");
let adminToken;
let aliceToken;
let aliceKey;
let ws;

before(async () => {
  adminToken = await login(USERS.admin);
  aliceToken = await login(USERS.alice);
  const aliceId = await userIdOf(adminToken, "alice");
  aliceKey = await adminGenerateApiKey(adminToken, `e2e-claude-alice-${tag}`, aliceId);

  ws = await createWorkspace(adminToken, `e2e-claude-${tag}`);
  await api("POST", `/admin/workspaces/${ws.id}/update-users`, {
    token: adminToken,
    json: { userIds: [aliceId] },
  });
  const saved = await api("POST", `/workspace/${ws.slug}/update`, {
    token: adminToken,
    json: { allowedModels: [A, SONNET, OPUS] },
  });
  assert.equal(saved.status, 200, saved.text);
});

after(async () => {
  if (ws) await deleteWorkspace(adminToken, ws.slug);
  if (aliceKey) await adminDeleteApiKey(adminToken, aliceKey.id);
});

test("选择 claude-sonnet-4-6 与 claude-opus-4-6：Web 与 /v1 均落到 mock-llm-c 并记录 TTFT 指标", async () => {
  const beforeSonnet = seriesValue(await scrape(), "ckb_llm_ttft_seconds_count", {
    provider: "anthropic",
    model: SONNET.model,
  });
  const beforeOpus = seriesValue(await scrape(), "ckb_llm_ttft_seconds_count", {
    provider: "anthropic",
    model: OPUS.model,
  });

  // 1) Web stream-chat 选择 sonnet
  const m1 = `CLAUDEW${tag}1`;
  const webSonnet = await webStreamChat(aliceToken, ws.slug, `Question ${m1}`, { model: SONNET });
  assert.equal(webSonnet.status, 200);
  assert.equal(webSonnet.error, null);
  assert.match(webSonnet.text, /[【[]mock:claude\/claude-sonnet-4-6[】\]]/);

  // 2) Web stream-chat 选择 opus
  const m2 = `CLAUDEW${tag}2`;
  const webOpus = await webStreamChat(aliceToken, ws.slug, `Question ${m2}`, { model: OPUS });
  assert.equal(webOpus.status, 200);
  assert.equal(webOpus.error, null);
  assert.match(webOpus.text, /[【[]mock:claude\/claude-opus-4-6[】\]]/);

  // 3) /v1 stream-chat 选择 sonnet
  const m3 = `CLAUDEV1S${tag}`;
  const v1Stream = await api("POST", `/v1/workspace/${ws.slug}/stream-chat`, {
    apiKey: aliceKey.secret,
    json: { message: `Stream ${m3}`, mode: "chat", model: SONNET },
  });
  assert.equal(v1Stream.status, 200);
  const summary = summarizeChatEvents(parseSse(v1Stream.text));
  assert.equal(summary.error, null);
  assert.match(summary.text, /[【[]mock:claude\/claude-sonnet-4-6[】\]]/);

  // 4) /v1 同步 chat 选择 opus
  const m4 = `CLAUDEV1C${tag}`;
  const v1Sync = await v1Chat(aliceKey.secret, ws.slug, `Sync ${m4}`, { model: OPUS });
  assert.equal(v1Sync.status, 200, v1Sync.text);
  assert.match(v1Sync.data.textResponse, /[【[]mock:claude\/claude-opus-4-6[】\]]/);

  // 核实 mock-llm-c 收到的请求与 model 字段（按最后一条消息区分，避免历史上下文包含前轮标记）
  const modelsForPrompt = async (marker) =>
    (await mockLog("c", marker))
      .filter(
        (e) =>
          e.kind === "chat" &&
          JSON.stringify(e.messages?.at(-1) || "").includes(marker)
      )
      .map((e) => e.model);
  assert.deepEqual(await modelsForPrompt(m1), [SONNET.model]);
  assert.deepEqual(await modelsForPrompt(m2), [OPUS.model]);
  assert.deepEqual(await modelsForPrompt(m3), [SONNET.model]);
  assert.deepEqual(await modelsForPrompt(m4), [OPUS.model]);

  // /metrics 中出现 provider="anthropic" 的 TTFT 样本（仅流式调用计数，同步 chat 不计入）
  const afterMetrics = await scrape();
  const afterSonnet = seriesValue(afterMetrics, "ckb_llm_ttft_seconds_count", {
    provider: "anthropic",
    model: SONNET.model,
  });
  const afterOpus = seriesValue(afterMetrics, "ckb_llm_ttft_seconds_count", {
    provider: "anthropic",
    model: OPUS.model,
  });
  assert.equal(afterSonnet, beforeSonnet + 2);
  assert.equal(afterOpus, beforeOpus + 1);
});

test("不在白名单内的 claude-haiku-4-5 在 Web 与 /v1 均返回 403 并附允许列表", async () => {
  const webRefused = await webStreamChat(aliceToken, ws.slug, "Refused?", { model: HAIKU });
  assert.equal(webRefused.status, 403);
  assert.deepEqual(webRefused.raw.data.allowedModels, [A, SONNET, OPUS]);

  const v1Refused = await v1Chat(aliceKey.secret, ws.slug, "Refused?", { model: HAIKU });
  assert.equal(v1Refused.status, 403);
  assert.deepEqual(v1Refused.data.allowedModels, [A, SONNET, OPUS]);
});
