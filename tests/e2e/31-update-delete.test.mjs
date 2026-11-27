// 删除/更新一致性（U8，Covers AE2）：替换、移除和从文档库删除之后，检索、模型上下文、
// 历史引用（Web、thread、/v1、导出）立即反映新状态；物理清理由 purge 任务最终完成。
// 回答正文属于会话记录不做改写（mock 回答会回显暗号），因此历史断言针对引用：
// 被删文档的引用必须是墓碑，且只出现在文档原文中的"正文短语"不再出现。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  api,
  login,
  USERS,
  nonce,
  REPO_DIR,
  webStreamChat,
  mockLog,
  adminGenerateApiKey,
  adminDeleteApiKey,
  createWorkspace,
  deleteWorkspace,
  uploadAndEmbed,
  replaceDocument,
  waitForJob,
  mockFaults,
  clearMockFaults,
} from "./lib/client.mjs";

const V1 = readFileSync(path.join(REPO_DIR, "demo/docs/rd-api-spec-v1.txt"), "utf8");
const V2 = readFileSync(path.join(REPO_DIR, "demo/docs/rd-api-spec-v2.txt"), "utf8");

let adminToken;
let issued;
let workspace;
const extraWorkspaces = [];

const isStatus = (...statuses) => (job) => statuses.includes(job.status);

async function search(slug, query) {
  const res = await api("POST", `/v1/workspace/${slug}/vector-search`, {
    apiKey: issued.secret,
    json: { query, topN: 20, scoreThreshold: 0 },
  });
  assert.equal(res.status, 200, res.text);
  return res.data.results.map((r) => r.text).join("\n");
}

async function ask(slug, question) {
  const tag = nonce("q");
  const result = await webStreamChat(adminToken, slug, `${question} ${tag}`);
  assert.equal(result.status, 200);
  assert.equal(result.error, null, `聊天不应报错：${result.error}`);
  const [entry] = (await mockLog("a", tag)).filter((e) => e.kind === "chat");
  return { ...result, prompt: JSON.stringify(entry?.messages ?? []) };
}

/** 生成一份带唯一暗号与唯一正文短语的文档。 */
function makeDoc(label) {
  const marker = `${label}-${Math.floor(Math.random() * 900000 + 100000)}`;
  const phrase = `正文短语${nonce("p")}`;
  return { marker, phrase, text: `测试文档。暗号 ${marker}。${phrase}。这一句只出现在原文里。` };
}

async function workspaceDocpaths(slug) {
  const { data } = await api("GET", `/workspace/${slug}`, { token: adminToken });
  return data.workspace.documents.map((d) => d.docpath);
}

/** 断言历史 JSON 中该文档的引用都是墓碑、原文短语不再出现。 */
function assertTombstoned(label, payload, { phrase, docId }) {
  const text = JSON.stringify(payload);
  assert.equal(text.includes(phrase), false, `${label}：原文短语不应再出现`);
  const sources = (payload.history ?? payload).flatMap((entry) => entry.sources ?? []);
  const cited = sources.filter((s) => s.docId === docId);
  assert.ok(cited.length > 0, `${label}：应能看到该文档的引用（墓碑）`);
  for (const source of cited) {
    assert.equal(source.deleted, true, `${label}：引用应标记为已删除`);
    assert.equal("text" in source, false, `${label}：墓碑不应带正文`);
  }
}

before(async () => {
  adminToken = await login(USERS.admin);
  issued = await adminGenerateApiKey(adminToken, nonce("u8-admin"));
  workspace = await createWorkspace(adminToken, nonce("lifecycle"));
  await clearMockFaults("a");
});

after(async () => {
  await clearMockFaults("a");
  for (const ws of [workspace, ...extraWorkspaces]) if (ws) await deleteWorkspace(adminToken, ws.slug);
  if (issued) await adminDeleteApiKey(adminToken, issued.id);
});

test("AE2：替换期间旧版本继续服务；替换成功后只检索到 v2，v1 不再进入 prompt，旧向量随后被清理", { timeout: 120_000 }, async () => {
  const { document: v1, job: v1Job } = await uploadAndEmbed(adminToken, workspace.slug, "接口规范.txt", V1);
  assert.equal((await waitForJob(adminToken, workspace.slug, v1Job.id)).status, "succeeded");
  const before = await ask(workspace.slug, "接口规范的编号是多少？");
  assert.match(before.prompt, /RDV1-1001/);

  // 只拖慢新版本（含 RDV2-2002）的嵌入，检索时的查询向量化不受影响
  await mockFaults("a", { target: "embeddings", delayMs: 6_000, match: "RDV2-2002" });
  let replace;
  try {
    replace = await replaceDocument(adminToken, workspace.slug, v1.location, "接口规范.txt", V2);
    assert.equal(replace.status, 200, replace.text);
    await waitForJob(adminToken, workspace.slug, replace.data.job.id, isStatus("processing"), 30_000);
    // 新版本嵌入期间旧版本继续服务。已写入但未切换的新 chunk 被检索过滤，
    // 这一点由 jest（lance 活动文档预过滤、worker 替换事务）覆盖。
    assert.match(await search(workspace.slug, "接口规范编号"), /RDV1-1001/, "替换完成前 v1 继续服务");
    assert.equal(
      (await workspaceDocpaths(workspace.slug)).includes(v1.location),
      true,
      "替换完成前 v1 仍是活动文档"
    );
  } finally {
    await clearMockFaults("a");
  }

  const done = await waitForJob(adminToken, workspace.slug, replace.data.job.id);
  assert.equal(done.status, "succeeded");
  const after = await ask(workspace.slug, "接口规范的编号是多少？");
  // 检索上下文（system 消息）只含 v2；对话历史里上一轮回答回显过 v1 暗号，
  // 那是会话记录，按一致性策略不改写，所以只断言 v1 的文档正文不再进入 prompt。
  const context = JSON.parse(after.prompt)[0]?.content ?? "";
  assert.match(context, /RDV2-2002/);
  assert.doesNotMatch(context, /RDV1-1001/, "检索上下文中不应再出现 v1");
  assert.doesNotMatch(after.prompt, /研发部接口规范（第一版）/, "prompt 中不应出现 v1 的文档正文");
  assert.doesNotMatch(await search(workspace.slug, "RDV1-1001 第一版"), /RDV1-1001/);

  const docpaths = await workspaceDocpaths(workspace.slug);
  assert.ok(docpaths.includes(replace.data.document.location));
  assert.equal(docpaths.includes(v1.location), false);

  const { data } = await api("GET", `/workspace/${workspace.slug}/index-jobs`, { token: adminToken });
  const purge = data.jobs.find((j) => j.operation === "purge" && j.docpath === v1.location);
  assert.ok(purge, "旧版本应排有 purge 任务");
  assert.equal((await waitForJob(adminToken, workspace.slug, purge.id)).status, "succeeded");
});

test("替换失败（注入嵌入故障）时旧版本继续服务，任务显示为失败", { timeout: 180_000 }, async () => {
  const doc = makeDoc("KEEP");
  const { document, job } = await uploadAndEmbed(adminToken, workspace.slug, "保留.txt", doc.text);
  await waitForJob(adminToken, workspace.slug, job.id);

  await mockFaults("a", { target: "embeddings", failNext: 5 });
  try {
    const replace = await replaceDocument(adminToken, workspace.slug, document.location, "保留.txt", makeDoc("NEWKEEP").text);
    assert.equal(replace.status, 200, replace.text);
    const failed = await waitForJob(adminToken, workspace.slug, replace.data.job.id, isStatus("succeeded", "failed"), 150_000);
    assert.equal(failed.status, "failed");
  } finally {
    await clearMockFaults("a");
  }
  assert.ok((await workspaceDocpaths(workspace.slug)).includes(document.location));
  assert.match(await search(workspace.slug, doc.marker), new RegExp(doc.marker));
});

test("从部门移除文档：请求结束时检索即不再命中；purge 任务随后完成", async () => {
  const doc = makeDoc("RM");
  const { document, job } = await uploadAndEmbed(adminToken, workspace.slug, "移除.txt", doc.text);
  await waitForJob(adminToken, workspace.slug, job.id);
  assert.match(await search(workspace.slug, doc.marker), new RegExp(doc.marker));

  const removal = await api("POST", `/workspace/${workspace.slug}/update-embeddings`, {
    token: adminToken,
    json: { adds: [], deletes: [document.location] },
  });
  assert.equal(removal.status, 200);
  assert.doesNotMatch(await search(workspace.slug, doc.marker), new RegExp(doc.marker), "read-your-delete");

  const { data } = await api("GET", `/workspace/${workspace.slug}/index-jobs`, { token: adminToken });
  const purge = data.jobs.find((j) => j.operation === "purge" && j.docpath === document.location);
  assert.equal((await waitForJob(adminToken, workspace.slug, purge.id)).status, "succeeded");
});

test("历史引用：移除文档后，Web 历史、thread 历史、/v1 聊天记录与导出中的引用都变为墓碑", async () => {
  const doc = makeDoc("HIST");
  const { document, job } = await uploadAndEmbed(adminToken, workspace.slug, "历史.txt", doc.text);
  const embedded = await waitForJob(adminToken, workspace.slug, job.id);
  const docId = embedded.targetDocId;

  const question = `${doc.marker} 是什么？`;
  await ask(workspace.slug, question);
  const thread = await api("POST", `/workspace/${workspace.slug}/thread/new`, { token: adminToken });
  const threadSlug = thread.data.thread.slug;
  const threadChat = await api("POST", `/workspace/${workspace.slug}/thread/${threadSlug}/stream-chat`, {
    token: adminToken,
    json: { message: question },
  });
  assert.equal(threadChat.status, 200);
  const v1Chat = await api("POST", `/v1/workspace/${workspace.slug}/chat`, {
    apiKey: issued.secret,
    json: { message: question, mode: "chat" },
  });
  assert.equal(v1Chat.status, 200);

  const webBefore = await api("GET", `/workspace/${workspace.slug}/chats`, { token: adminToken });
  assert.ok(JSON.stringify(webBefore.data).includes(doc.phrase), "删除前历史引用带有原文");

  await api("POST", `/workspace/${workspace.slug}/update-embeddings`, {
    token: adminToken,
    json: { adds: [], deletes: [document.location] },
  });

  const web = await api("GET", `/workspace/${workspace.slug}/chats`, { token: adminToken });
  assertTombstoned("Web 历史", web.data, { phrase: doc.phrase, docId });
  const threadHistory = await api("GET", `/workspace/${workspace.slug}/thread/${threadSlug}/chats`, { token: adminToken });
  assertTombstoned("thread 历史", threadHistory.data, { phrase: doc.phrase, docId });
  const v1History = await api("GET", `/v1/workspace/${workspace.slug}/chats`, { apiKey: issued.secret });
  assertTombstoned("/v1 聊天记录", v1History.data, { phrase: doc.phrase, docId });
  const exported = await api("GET", "/system/export-chats?type=json", { token: adminToken });
  assert.equal(exported.status, 200);
  assert.equal(exported.text.includes(doc.phrase), false, "导出中不应再出现原文短语");
});

test("从文档库删除：所有工作区的引用都变墓碑，检索不再命中，文档从各工作区消失", async () => {
  const second = await createWorkspace(adminToken, nonce("lifecycle-2"));
  extraWorkspaces.push(second);
  const doc = makeDoc("LIB");
  const { document, job } = await uploadAndEmbed(adminToken, workspace.slug, "文档库.txt", doc.text);
  const first = await waitForJob(adminToken, workspace.slug, job.id);
  const added = await api("POST", `/workspace/${second.slug}/update-embeddings`, {
    token: adminToken,
    json: { adds: [document.location], deletes: [] },
  });
  const secondJob = await waitForJob(adminToken, second.slug, added.data.jobs[0].id);
  await ask(workspace.slug, `${doc.marker} 是什么？`);
  await ask(second.slug, `${doc.marker} 是什么？`);

  const removed = await api("DELETE", "/system/remove-document", {
    token: adminToken,
    json: { name: document.location },
  });
  assert.equal(removed.status, 200);

  for (const [ws, docId] of [
    [workspace, first.targetDocId],
    [second, secondJob.targetDocId],
  ]) {
    assert.equal((await workspaceDocpaths(ws.slug)).includes(document.location), false);
    assert.doesNotMatch(await search(ws.slug, doc.marker), new RegExp(doc.marker));
    const history = await api("GET", `/workspace/${ws.slug}/chats`, { token: adminToken });
    assertTombstoned(`${ws.slug} 历史`, history.data, { phrase: doc.phrase, docId });
  }
});
