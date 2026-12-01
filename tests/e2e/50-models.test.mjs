// 两个模型端点与工作区模型白名单（U12，Covers AE7）：
// 研发部可选 A、B，财务部只用默认模型 A。不允许的选择返回 403 和允许列表，且不改动工作区设置；
// 允许的选择只对本次请求生效，请求落到对应的 mock 端点。Web、/v1 和 thread 走同一校验。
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
  mockLog,
} from "./lib/client.mjs";

const A = { provider: "generic-openai", model: "ckb-alpha" };
const B = { provider: "litellm", model: "ckb-beta" };
const CONFIGURED_LABELS = (() => {
  try {
    return JSON.parse(process.env.CKB_MODEL_LABELS || "{}");
  } catch {
    return {};
  }
})();
const labelOf = (provider) =>
  typeof CONFIGURED_LABELS[provider] === "string" && CONFIGURED_LABELS[provider]
    ? CONFIGURED_LABELS[provider]
    : provider;
const tag = nonce("models").replace(/[^a-z0-9]/gi, "");
let adminToken;
let aliceToken;
let bobToken;
let aliceKey;
let bobKey;
let adminKey;
let rd;
let fin;

before(async () => {
  adminToken = await login(USERS.admin);
  aliceToken = await login(USERS.alice);
  bobToken = await login(USERS.bob);
  const aliceId = await userIdOf(adminToken, "alice");
  const bobId = await userIdOf(adminToken, "bob");
  aliceKey = await adminGenerateApiKey(adminToken, `e2e-models-alice-${tag}`, aliceId);
  bobKey = await adminGenerateApiKey(adminToken, `e2e-models-bob-${tag}`, bobId);
  adminKey = await adminGenerateApiKey(adminToken, `e2e-models-admin-${tag}`);

  rd = await createWorkspace(adminToken, `e2e-models-rd-${tag}`);
  fin = await createWorkspace(adminToken, `e2e-models-fin-${tag}`);
  for (const [workspace, userId] of [
    [rd, aliceId],
    [fin, bobId],
  ])
    await api("POST", `/admin/workspaces/${workspace.id}/update-users`, {
      token: adminToken,
      json: { userIds: [userId] },
    });
  const saved = await api("POST", `/workspace/${rd.slug}/update`, {
    token: adminToken,
    json: { allowedModels: [A, B] },
  });
  assert.equal(saved.status, 200, saved.text);
});

after(async () => {
  for (const workspace of [rd, fin]) if (workspace) await deleteWorkspace(adminToken, workspace.slug);
  for (const key of [aliceKey, bobKey, adminKey]) if (key) await adminDeleteApiKey(adminToken, key.id);
});

/** 带唯一标记发一条 Web 流式消息，返回 { status, data, marker }。 */
async function webChat(token, slug, model) {
  const marker = `MODELPICK${tag}${Math.random().toString(36).slice(2, 8)}`;
  const chat = await webStreamChat(token, slug, `Which model answers ${marker}?`, model === undefined ? {} : { model });
  return { status: chat.status, data: chat.raw.data, error: chat.error, marker };
}

/** 该标记的聊天请求分别落到了哪个 mock 端点、用了哪个模型。 */
async function servedBy(marker) {
  const [a, b] = await Promise.all([mockLog("a", marker), mockLog("b", marker)]);
  const chats = (entries) => entries.filter((e) => e.kind === "chat").map((e) => e.model);
  return { a: chats(a), b: chats(b) };
}

test("成员可以读取本工作区可选的模型；空白名单只含默认模型", async () => {
  const mine = await api("GET", `/workspace/${rd.slug}/models`, { token: aliceToken });
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.data.default, A);
  assert.deepEqual(mine.data.models, [
    { ...A, label: labelOf(A.provider), default: true },
    { ...B, label: labelOf(B.provider), default: false },
  ]);
  // 白名单原文与全实例 provider 只给管理员（U5，models-7）。
  assert.equal("allowlist" in mine.data, false);
  assert.equal("providers" in mine.data, false);
  const asAdmin = await api("GET", `/workspace/${rd.slug}/models`, { token: adminToken });
  assert.ok(asAdmin.data.providers.includes("generic-openai"));
  assert.ok(asAdmin.data.providers.includes("litellm"));
  assert.ok(asAdmin.data.providers.includes("anthropic"));

  const theirs = await api("GET", `/workspace/${fin.slug}/models`, { token: bobToken });
  assert.deepEqual(theirs.data.models, [{ ...A, label: labelOf(A.provider), default: true }]);
  assert.equal("allowlist" in theirs.data, false);
  assert.deepEqual(
    (await api("GET", `/workspace/${fin.slug}/models`, { token: adminToken })).data.allowlist,
    []
  );
  assert.equal((await api("GET", `/workspace/${fin.slug}/models`, { token: aliceToken })).status, 404);
});

test("AE7：bob 选择不允许的模型 B 返回 403 和允许列表，工作区设置不变、请求未发出", async () => {
  const before = (await api("GET", `/workspace/${fin.slug}`, { token: adminToken })).data.workspace;
  const { status, data, marker } = await webChat(bobToken, fin.slug, B);
  assert.equal(status, 403);
  assert.deepEqual(data.allowedModels, [A]);
  const after = (await api("GET", `/workspace/${fin.slug}`, { token: adminToken })).data.workspace;
  for (const field of ["chatProvider", "chatModel", "allowedModels"]) assert.equal(after[field], before[field]);
  assert.deepEqual(await servedBy(marker), { a: [], b: [] });
});

test("AE7：bob 选择允许的模型 A，由 mock-llm-a 回答", async () => {
  const { status, error, marker } = await webChat(bobToken, fin.slug, A);
  assert.equal(status, 200);
  assert.equal(error, null);
  assert.deepEqual(await servedBy(marker), { a: ["ckb-alpha"], b: [] });
});

test("AE7：研发部 alice 选择模型 B，由 mock-llm-b 回答，且不写回工作区", async () => {
  const { status, error, marker } = await webChat(aliceToken, rd.slug, B);
  assert.equal(status, 200);
  assert.equal(error, null);
  assert.deepEqual(await servedBy(marker), { a: [], b: ["ckb-beta"] });
  const workspace = (await api("GET", `/workspace/${rd.slug}`, { token: adminToken })).data.workspace;
  assert.equal(workspace.chatProvider, null);
  assert.equal(workspace.chatModel, null);
});

test("/v1 的 chat、stream-chat 与 thread chat 接受同样的 model 并走同一校验", async () => {
  const marker = `V1PICK${tag}`;
  const sync = await v1Chat(aliceKey.secret, rd.slug, `sync ${marker}`, { model: B });
  assert.equal(sync.status, 200, sync.text);

  const stream = await api("POST", `/v1/workspace/${rd.slug}/stream-chat`, {
    apiKey: aliceKey.secret,
    json: { message: `stream ${marker}`, mode: "chat", model: B },
  });
  assert.equal(stream.status, 200);
  assert.ok(parseSse(stream.text).some((e) => e.type === "textResponseChunk"));

  const thread = await api("POST", `/v1/workspace/${rd.slug}/thread/new`, { apiKey: aliceKey.secret, json: {} });
  const threadChat = await api("POST", `/v1/workspace/${rd.slug}/thread/${thread.data.thread.slug}/chat`, {
    apiKey: aliceKey.secret,
    json: { message: `thread ${marker}`, mode: "chat", model: B },
  });
  assert.equal(threadChat.status, 200, threadChat.text);
  assert.equal((await servedBy(marker)).b.length, 3);

  const refused = await v1Chat(bobKey.secret, fin.slug, `refused ${marker}`, { model: B });
  assert.equal(refused.status, 403);
  assert.deepEqual(refused.data.allowedModels, [A]);
});

test("不指定模型用工作区默认模型；格式错误的 model 返回 400", async () => {
  const plain = await webChat(aliceToken, rd.slug);
  assert.equal(plain.status, 200);
  assert.deepEqual(await servedBy(plain.marker), { a: ["ckb-alpha"], b: [] });

  for (const model of ["ckb-beta", { provider: "litellm" }, [B]]) {
    const web = await webChat(aliceToken, rd.slug, model);
    assert.equal(web.status, 400, JSON.stringify(model));
    const v1 = await v1Chat(aliceKey.secret, rd.slug, "malformed", { model });
    assert.equal(v1.status, 400);
  }
});

test("只有管理员能编辑白名单", async () => {
  const web = await api("POST", `/workspace/${rd.slug}/update`, {
    token: aliceToken,
    json: { allowedModels: [A] },
  });
  assert.ok([401, 403].includes(web.status), `Web：${web.status}`);
  const v1 = await api("POST", `/v1/workspace/${rd.slug}/update`, {
    apiKey: aliceKey.secret,
    json: { allowedModels: [A] },
  });
  assert.equal(v1.status, 403);
  const models = await api("GET", `/workspace/${rd.slug}/models`, { token: adminToken });
  assert.deepEqual(models.data.allowlist, [A, B]);
});

test("白名单不含默认模型时保存被拒；白名单非空时把默认模型改到白名单外也被拒", async () => {
  const withoutDefault = await api("POST", `/workspace/${rd.slug}/update`, {
    token: adminToken,
    json: { allowedModels: [B] },
  });
  assert.equal(withoutDefault.status, 400);
  assert.match(withoutDefault.data.message, /default model/);

  const unconfigured = await api("POST", `/workspace/${rd.slug}/update`, {
    token: adminToken,
    json: { allowedModels: [A, { provider: "openai", model: "gpt-x" }] },
  });
  assert.equal(unconfigured.status, 400);

  const offList = await api("POST", `/v1/workspace/${rd.slug}/update`, {
    apiKey: adminKey.secret,
    json: { chatProvider: "litellm", chatModel: "ckb-gamma" },
  });
  assert.equal(offList.status, 400);

  const onList = await api("POST", `/workspace/${rd.slug}/update`, {
    token: adminToken,
    json: { chatProvider: "litellm", chatModel: "ckb-beta" },
  });
  assert.equal(onList.status, 200, onList.text);
  const reset = await api("POST", `/workspace/${rd.slug}/update`, {
    token: adminToken,
    json: { chatProvider: "default" },
  });
  assert.equal(reset.status, 200);
  assert.deepEqual((await api("GET", `/workspace/${rd.slug}/models`, { token: adminToken })).data.allowlist, [A, B]);
});

test("管理员移除模型后，持有旧选择的员工得到 403 和新的允许列表", async () => {
  const saved = await api("POST", `/workspace/${rd.slug}/update`, {
    token: adminToken,
    json: { allowedModels: [A] },
  });
  assert.equal(saved.status, 200);
  const { status, data, marker } = await webChat(aliceToken, rd.slug, B);
  assert.equal(status, 403);
  assert.deepEqual(data.allowedModels, [A]);
  assert.deepEqual(await servedBy(marker), { a: [], b: [] });
});

test("/v1 模型发现：员工只得到本部门工作区的可选模型和默认模型，不含白名单与服务商列表", async () => {
  // 前面的用例可能改过白名单，这里重置为 [A, B] 后再断言
  const saved = await api("POST", `/workspace/${rd.slug}/update`, {
    token: adminToken,
    json: { allowedModels: [A, B] },
  });
  assert.equal(saved.status, 200, saved.text);

  const mine = await api("GET", `/v1/workspace/${rd.slug}/models`, { apiKey: aliceKey.secret });
  assert.equal(mine.status, 200, mine.text);
  assert.deepEqual(Object.keys(mine.data).sort(), ["default", "models"]);
  assert.deepEqual(mine.data.default, A);
  assert.deepEqual(mine.data.models, [
    { ...A, label: labelOf(A.provider), default: true },
    { ...B, label: labelOf(B.provider), default: false },
  ]);

  const theirs = await api("GET", `/v1/workspace/${fin.slug}/models`, { apiKey: bobKey.secret });
  assert.equal(theirs.status, 200);
  assert.deepEqual(theirs.data.models, [{ ...A, label: labelOf(A.provider), default: true }]);
  assert.equal("allowlist" in theirs.data, false);
  assert.equal("providers" in theirs.data, false);

  const crossed = await api("GET", `/v1/workspace/${fin.slug}/models`, { apiKey: aliceKey.secret });
  assert.equal(crossed.status, 404);

  // 列出的每一项都能直接用于 /v1 聊天
  const marker = `V1LISTED${tag}`;
  const chat = await v1Chat(aliceKey.secret, rd.slug, `listed ${marker}`, {
    model: { provider: mine.data.models[1].provider, model: mine.data.models[1].model },
  });
  assert.equal(chat.status, 200, chat.text);
});
