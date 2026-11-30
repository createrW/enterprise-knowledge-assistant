// 后台索引（U7，Covers AE6）：文档加入部门后接口立即返回任务，由 worker 持久化执行嵌入；
// 支持有上限的自动重试、管理员手动重试、去重、不可重试失败和处理中取消。
// 在独立的临时工作区中运行，结束后删除，不影响演示数据。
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
  createRawDocument,
  waitForJob,
  mockFaults,
  clearMockFaults,
  withMockFaults,
} from "./lib/client.mjs";

let adminToken;
let adminKey;
let issued;
let workspace;

const isStatus = (...statuses) => (job) => statuses.includes(job.status);

async function enqueue(adds = [], deletes = []) {
  const res = await api("POST", `/workspace/${workspace.slug}/update-embeddings`, {
    token: adminToken,
    json: { adds, deletes },
  });
  assert.equal(res.status, 200, res.text);
  return res.data.jobs;
}

async function newDocument(marker) {
  return createRawDocument(
    adminKey,
    `${marker}.txt`,
    `索引测试文档。唯一标记 ${marker}。这一段文字用于验证后台索引任务的行为。`
  );
}

async function search(query) {
  const res = await api("POST", `/v1/workspace/${workspace.slug}/vector-search`, {
    apiKey: adminKey,
    json: { query, topN: 20, scoreThreshold: 0 },
  });
  assert.equal(res.status, 200, res.text);
  return res.data.results;
}

async function workspaceDocs() {
  const { data } = await api("GET", `/workspace/${workspace.slug}`, { token: adminToken });
  return data.workspace.documents;
}

before(async () => {
  adminToken = await login(USERS.admin);
  issued = await adminGenerateApiKey(adminToken, nonce("idx-admin"));
  adminKey = issued.secret;
  workspace = await createWorkspace(adminToken, nonce("idx"));
  // alice 作为成员加入，用于验证成员视角的状态接口
  await api("POST", `/admin/workspaces/${workspace.id}/update-users`, {
    token: adminToken,
    json: { userIds: [await userIdOf(adminToken, "alice")] },
  });
  await clearMockFaults("a");
});

after(async () => {
  await clearMockFaults("a");
  if (workspace) await deleteWorkspace(adminToken, workspace.slug);
  if (issued) await adminDeleteApiKey(adminToken, issued.id);
});

test("加入文档后接口立即返回任务；任务成功后文档出现在工作区，chunk 可被检索到", async () => {
  const marker = nonce("IDX-OK").toUpperCase();
  const docpath = await newDocument(marker);
  const startedAt = Date.now();
  const [job] = await enqueue([docpath]);
  assert.ok(Date.now() - startedAt < 3_000, "接口应立即返回");
  assert.ok(job.id);
  assert.equal(job.operation, "embed");

  const done = await waitForJob(adminToken, workspace.slug, job.id);
  assert.equal(done.status, "succeeded");
  assert.equal(done.attempts, 1);

  const doc = (await workspaceDocs()).find((d) => d.docpath === docpath);
  assert.ok(doc, "工作区应包含该文档");
  assert.equal(doc.docId, job.targetDocId, "文档以任务入队时固定的 docId 写入");
  assert.ok((await search(marker)).some((r) => r.text.includes(marker)), "chunk 应可检索");
});

test("同一文档已有活动任务时再次入队，不会产生第二个任务", async () => {
  const docpath = await newDocument(nonce("IDX-DUP").toUpperCase());
  await mockFaults("a", { target: "embeddings", delayMs: 2_000 });
  try {
    const [first] = await enqueue([docpath]);
    const [second] = await enqueue([docpath]);
    assert.equal(second.id, first.id);
  } finally {
    await clearMockFaults("a");
  }
  const { data } = await api("GET", `/workspace/${workspace.slug}/index-jobs`, { token: adminToken });
  const jobs = data.jobs.filter((j) => j.docpath === docpath);
  assert.equal(jobs.length, 1);
  assert.equal((await waitForJob(adminToken, workspace.slug, jobs[0].id)).status, "succeeded");
});

test("AE6：嵌入故障 failNext=2 时第 3 次尝试成功；failNext=5 时失败并记录 lastError；清除故障后管理员重试成功", { timeout: 240_000 }, async () => {
  await withMockFaults("a", { target: "embeddings", failNext: 2 }, async () => {
    const [recovering] = await enqueue([await newDocument(nonce("IDX-RETRY").toUpperCase())]);
    const recovered = await waitForJob(adminToken, workspace.slug, recovering.id, isStatus("succeeded", "failed"), 120_000);
    assert.equal(recovered.status, "succeeded");
    assert.equal(recovered.attempts, 3);
  });

  // failNext=5 多于最大尝试次数 3：剩余的 2 次由 withMockFaults 结束时清除，不会漏到后面的用例
  const failing = await withMockFaults("a", { target: "embeddings", failNext: 5 }, async () => {
    const [job] = await enqueue([await newDocument(nonce("IDX-FAIL").toUpperCase())]);
    const failed = await waitForJob(adminToken, workspace.slug, job.id, isStatus("succeeded", "failed"), 120_000);
    assert.equal(failed.status, "failed");
    assert.equal(failed.attempts, 3);
    assert.match(failed.lastError, /mock injected embeddings failure/);
    return job;
  });

  const retry = await api("POST", `/workspace/${workspace.slug}/index-jobs/${failing.id}/retry`, { token: adminToken });
  assert.equal(retry.status, 200, retry.text);
  const retried = await waitForJob(adminToken, workspace.slug, failing.id, isStatus("succeeded", "failed"));
  assert.equal(retried.status, "succeeded");
});

test("索引错误分类（R1）：嵌入服务返回配置类错误（401）时首次失败即永久失败，不消耗重试预算", async () => {
  await withMockFaults("a", { target: "embeddings", failNext: 1, status: 401 }, async () => {
    const [job] = await enqueue([await newDocument(nonce("IDX-401").toUpperCase())]);
    const failed = await waitForJob(adminToken, workspace.slug, job.id, isStatus("succeeded", "failed"), 60_000);
    assert.equal(failed.status, "failed");
    assert.equal(failed.attempts, 1, "配置错误首次尝试就该永久失败，不应重试");
    assert.equal(failed.errorKind, "embedder_config");
  });
});

test("源文件缺失不重试；成员能看到任务但看不到错误详情，非成员返回 404，重试仅限管理员", async () => {
  const [job] = await enqueue([`custom-documents/${nonce("missing")}.json`]);
  const failed = await waitForJob(adminToken, workspace.slug, job.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.attempts, 1, "不可重试的失败只尝试一次");
  assert.equal(failed.lastError, "Failed to load file data");
  assert.equal(failed.errorKind, "missing_source");

  const aliceToken = await login(USERS.alice);
  const memberView = await api("GET", `/workspace/${workspace.slug}/index-jobs`, { token: aliceToken });
  assert.equal(memberView.status, 200);
  const seen = memberView.data.jobs.find((j) => j.id === job.id);
  assert.equal(seen.hasError, true);
  assert.equal("lastError" in seen, false);

  const memberRetry = await api("POST", `/workspace/${workspace.slug}/index-jobs/${job.id}/retry`, { token: aliceToken });
  assert.notEqual(memberRetry.status, 200);

  const bobView = await api("GET", `/workspace/${workspace.slug}/index-jobs`, { token: await login(USERS.bob) });
  assert.equal(bobView.status, 404);
});

test("嵌入进行中删除文档：删除立即生效，worker 放弃写入并把任务记为 cancelled，文档不会出现在检索中", async () => {
  const marker = nonce("IDX-CANCEL").toUpperCase();
  const docpath = await newDocument(marker);
  await mockFaults("a", { target: "embeddings", delayMs: 4_000 });
  let job;
  try {
    [job] = await enqueue([docpath]);
    await waitForJob(adminToken, workspace.slug, job.id, isStatus("processing"), 30_000);
    const removal = await enqueue([], [docpath]);
    assert.deepEqual(removal, []);
  } finally {
    await clearMockFaults("a");
  }
  const settled = await waitForJob(adminToken, workspace.slug, job.id, isStatus("succeeded", "failed", "cancelled"), 60_000);
  assert.equal(settled.status, "cancelled");
  assert.equal((await workspaceDocs()).some((d) => d.docpath === docpath), false);
  assert.equal((await search(marker)).some((r) => r.text.includes(marker)), false, "已删除文档的 chunk 不应被检索到");
});

test("/v1 重试失败任务：管理员 key 重试后任务成功；员工 key 返回 403；未知工作区 404；其他工作区的任务不可重试", { timeout: 240_000 }, async () => {
  const job = await withMockFaults("a", { target: "embeddings", failNext: 5 }, async () => {
    const [queued] = await enqueue([await newDocument(nonce("IDX-V1RETRY").toUpperCase())]);
    const failed = await waitForJob(adminToken, workspace.slug, queued.id, isStatus("succeeded", "failed"), 120_000);
    assert.equal(failed.status, "failed");
    return queued;
  });

  const route = (slug) => `/v1/workspace/${slug}/index-jobs/${job.id}/retry`;
  const aliceKey = await adminGenerateApiKey(adminToken, nonce("idx-alice"), await userIdOf(adminToken, "alice"));
  const other = await createWorkspace(adminToken, nonce("idx-other"));
  try {
    // 成员 key 即使属于该工作区也只能得到 403，任务保持 failed
    const member = await api("POST", route(workspace.slug), { apiKey: aliceKey.secret });
    assert.equal(member.status, 403);

    const unknown = await api("POST", route(nonce("no-such-workspace")), { apiKey: adminKey });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.data.job, null);

    // 任务只能经由它所属的工作区重试
    const crossed = await api("POST", route(other.slug), { apiKey: adminKey });
    assert.equal(crossed.status, 400);
    assert.equal(crossed.data.job, null);
    const stillFailed = (await api("GET", `/v1/workspace/${workspace.slug}/index-jobs`, { apiKey: adminKey })).data.jobs.find(
      (j) => j.id === job.id
    );
    assert.equal(stillFailed.status, "failed");

    const retry = await api("POST", route(workspace.slug), { apiKey: adminKey });
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.data.job.id, job.id);
    assert.equal(retry.data.error, null);
    const retried = await waitForJob(adminToken, workspace.slug, job.id, isStatus("succeeded", "failed"));
    assert.equal(retried.status, "succeeded");

    // 已成功的任务不能再次重试
    const again = await api("POST", route(workspace.slug), { apiKey: adminKey });
    assert.equal(again.status, 400);
  } finally {
    await adminDeleteApiKey(adminToken, aliceKey.id);
    await deleteWorkspace(adminToken, other.slug);
  }
});

test("U4：已入库的路径再次加入不会产生第二条文档，响应中列为已存在", async () => {
  const location = await newDocument(nonce("dup-indexed"));
  const [job] = await enqueue([location]);
  const done = await waitForJob(adminToken, workspace.slug, job.id);
  assert.equal(done.status, "succeeded");

  const res = await api("POST", `/workspace/${workspace.slug}/update-embeddings`, {
    token: adminToken,
    json: { adds: [location] },
  });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.data.jobs, [], "已入库的路径不应再入队");
  assert.deepEqual(res.data.alreadyIndexed, [location]);
  const docs = (await workspaceDocs()).filter((d) => d.docpath === location);
  assert.equal(docs.length, 1, "工作区中该路径只有一条文档");
});

test("U4：两个请求并发加入同一路径，只产生一个活动任务（真实 SQLite 上的部分唯一索引兜底）", async () => {
  const location = await newDocument(nonce("dup-race"));
  const responses = await Promise.all(
    [1, 2, 3].map(() =>
      api("POST", `/v1/workspace/${workspace.slug}/update-embeddings`, {
        apiKey: adminKey,
        json: { adds: [location] },
      })
    )
  );
  for (const res of responses) assert.equal(res.status, 200, res.text);
  const ids = new Set(responses.flatMap((res) => res.data.jobs.map((j) => j.id)));
  assert.equal(ids.size, 1, `应只有一个任务，实际：${[...ids].join(",")}`);
  const done = await waitForJob(adminToken, workspace.slug, [...ids][0]);
  assert.equal(done.status, "succeeded");
  const docs = (await workspaceDocs()).filter((d) => d.docpath === location);
  assert.equal(docs.length, 1);
});

test("U4：update-embeddings 的输入有边界，网页与 /v1 都返回 400 且不创建任务", async () => {
  const bad = [
    { adds: "custom-documents/a.json" },
    { adds: Array(501).fill("custom-documents/a.json") },
    { deletes: ["x".repeat(1025)] },
  ];
  const before = (await api("GET", `/workspace/${workspace.slug}/index-jobs`, { token: adminToken })).data.jobs.length;
  for (const json of bad) {
    const web = await api("POST", `/workspace/${workspace.slug}/update-embeddings`, { token: adminToken, json });
    assert.equal(web.status, 400, `网页：${JSON.stringify(json).slice(0, 60)} -> ${web.status}`);
    const v1 = await api("POST", `/v1/workspace/${workspace.slug}/update-embeddings`, { apiKey: adminKey, json });
    assert.equal(v1.status, 400, `/v1：${JSON.stringify(json).slice(0, 60)} -> ${v1.status}`);
  }
  const afterCount = (await api("GET", `/workspace/${workspace.slug}/index-jobs`, { token: adminToken })).data.jobs.length;
  assert.equal(afterCount, before, "不应创建任何任务");
});
