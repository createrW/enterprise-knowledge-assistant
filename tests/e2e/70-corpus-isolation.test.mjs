// 企业语料 abc-v1 部门隔离与权限矩阵验证（Stage 7）：
// - alice -> abc-rnd + abc-all，carol -> abc-hr + abc-all，dave -> abc-sec + abc-all，bob -> abc-all
// - 每人用自己的 key 问本部门问题：回显本部门编号，不出现其他私有部门编号
// - 跨部门访问（如 bob 访问 abc-hr）返回 403/404
// - abc-all 对 4 人全部可见
// - 合规一票否决排除文档不入任何工作区
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  api,
  login,
  USERS,
  nonce,
  userIdOf,
  adminGenerateApiKey,
  adminDeleteApiKey,
  v1Chat,
  markersIn,
} from "./lib/client.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const CORPUS_MANIFEST = JSON.parse(
  readFileSync(path.join(REPO_ROOT, "demo/corpus/abc-v1/manifest.json"), "utf8")
);

function requireExtraPass(name) {
  const val = process.env[name];
  if (!val) throw new Error(`缺少环境变量 ${name}（不可跳过语料隔离测试）`);
  return val;
}

const deptMarkers = (dept) =>
  CORPUS_MANIFEST.documents
    .filter((d) => d.department === dept)
    .flatMap((d) => Object.keys(d.markers || {}));

const RND_MARKERS = deptMarkers("abc-rnd");
const HR_MARKERS = deptMarkers("abc-hr");
const SEC_MARKERS = deptMarkers("abc-sec");
const ALL_MARKERS = deptMarkers("abc-all");

function documentTitle(doc) {
  try {
    return JSON.parse(doc.metadata || "{}").title || doc.filename || doc.title || "";
  } catch {
    return doc.filename || doc.title || "";
  }
}

function assertAllowedSources(sources, allowedPrefixes, context) {
  if (!Array.isArray(sources) || sources.length === 0) return;
  for (const s of sources) {
    const title = s?.title || documentTitle(s);
    const ok = allowedPrefixes.some((p) => String(title).startsWith(p));
    assert.ok(ok, `${context} source 标题应以允许前缀开头（${allowedPrefixes.join("/")}），实际：${title}`);
  }
}

const tag = nonce("corpus").replace(/[^a-z0-9]/gi, "");
let adminToken;
const tokens = {};
const keys = {};
const tempKeyIds = [];

before(async () => {
  const carolUser = { username: "carol", password: requireExtraPass("CKB_CAROL_PASSWORD") };
  const daveUser = { username: "dave", password: requireExtraPass("CKB_DAVE_PASSWORD") };

  adminToken = await login(USERS.admin);
  tokens.alice = await login(USERS.alice);
  tokens.bob = await login(USERS.bob);
  tokens.carol = await login(carolUser);
  tokens.dave = await login(daveUser);

  for (const name of ["alice", "bob", "carol", "dave"]) {
    const uid = await userIdOf(adminToken, name);
    const issued = await adminGenerateApiKey(adminToken, `e2e-corpus-${name}-${tag}`, uid);
    keys[name] = issued.secret;
    tempKeyIds.push(issued.id);
  }
});

after(async () => {
  for (const id of tempKeyIds) {
    if (adminToken) await adminDeleteApiKey(adminToken, id).catch(() => {});
  }
});

test("abc-v1 语料已按 33 篇入库 4 个工作区，legal 否决文档已排除", async () => {
  assert.equal(CORPUS_MANIFEST.documents.length, 33);
  assert.equal(CORPUS_MANIFEST.excluded.length, 1);

  const expectedCounts = { "abc-rnd": 16, "abc-hr": 8, "abc-sec": 7, "abc-all": 2 };
  const forbiddenBase = CORPUS_MANIFEST.excluded[0].file.replace(/\.md$/, "");

  for (const [slug, expected] of Object.entries(expectedCounts)) {
    const res = await api("GET", `/workspace/${slug}`, { token: adminToken });
    assert.equal(res.status, 200, `获取 ${slug} 失败`);
    const docs = res.data?.workspace?.documents || [];
    assert.equal(docs.length, expected, `${slug} 文档数量不符`);
    const titles = docs.map(documentTitle);
    assert.ok(
      titles.every((t) => !String(t).includes(forbiddenBase)),
      `${slug} 不应包含被 legal 否决的文档：${forbiddenBase}`
    );
  }
});

test("部门成员用本人 API key 提问本部门工作区：命中本部门编号且不泄露其他私有部门", async () => {
  const cases = [
    {
      user: "alice",
      slug: "abc-rnd",
      message: "代码评审（Code Review）与合并门禁规范中关于双签与门禁的要求是什么？",
      own: RND_MARKERS,
      otherPrivate: [...HR_MARKERS, ...SEC_MARKERS],
      allowedPrefixes: ["ABCRND-", "ABCALL-"],
    },
    {
      user: "carol",
      slug: "abc-hr",
      message: "员工入职指引与双城协同落地指南包含哪些具体步骤？",
      own: HR_MARKERS,
      otherPrivate: [...RND_MARKERS, ...SEC_MARKERS],
      allowedPrefixes: ["ABCHR-", "ABCALL-"],
    },
    {
      user: "dave",
      slug: "abc-sec",
      message: "7×24 安全事件分级、应急响应与处置 SOP 如何划分事件等级？",
      own: SEC_MARKERS,
      otherPrivate: [...RND_MARKERS, ...HR_MARKERS],
      allowedPrefixes: ["ABCSEC-", "ABCALL-"],
    },
  ];

  for (const c of cases) {
    const res = await v1Chat(keys[c.user], c.slug, c.message);
    assert.equal(res.status, 200, `${c.user} 访问 ${c.slug} 失败：HTTP ${res.status}`);
    const text = res.data?.textResponse || "";
    const hitOwn = markersIn(text, c.own);
    const hitOther = markersIn(text, c.otherPrivate);
    assert.ok(hitOwn.length >= 1, `${c.user} 在 ${c.slug} 的回答应命中本部门编号，实际：${text.slice(0, 200)}`);
    assert.deepEqual(hitOther, [], `${c.user} 在 ${c.slug} 不得出现其他部门编号：${hitOther.join(",")}`);
    assertAllowedSources(res.data?.sources, c.allowedPrefixes, `${c.user}/${c.slug}`);
  }
});

test("跨部门访问被拒绝：bob 访问 abc-hr 返回 403/404，carol 访问 abc-sec 返回 403/404", async () => {
  const deniedPairs = [
    ["bob", "abc-hr"],
    ["bob", "abc-sec"],
    ["bob", "abc-rnd"],
    ["carol", "abc-rnd"],
    ["carol", "abc-sec"],
    ["dave", "abc-hr"],
  ];

  for (const [user, slug] of deniedPairs) {
    const webRes = await api("GET", `/workspace/${slug}`, { token: tokens[user] });
    const webDenied =
      webRes.status === 403 ||
      webRes.status === 404 ||
      (webRes.status === 200 && webRes.data?.workspace === null);
    assert.ok(webDenied, `Web GET ${user} -> ${slug} 不应返回工作区内容，实际 ${webRes.status} ${JSON.stringify(webRes.data)}`);

    const v1Get = await api("GET", `/v1/workspace/${slug}`, { apiKey: keys[user] });
    assert.ok([403, 404].includes(v1Get.status), `v1 GET ${user} -> ${slug} 期望 403/404，实际 ${v1Get.status}`);

    const v1Res = await v1Chat(keys[user], slug, "请给出部门文档编号");
    assert.ok([403, 404].includes(v1Res.status), `v1 chat ${user} -> ${slug} 期望 403/404，实际 ${v1Res.status}`);
  }
});

test("abc-all 公共工作区对 alice、bob、carol、dave 四人均可见且不触发跨部门隔离拦截", async () => {
  for (const user of ["alice", "bob", "carol", "dave"]) {
    const webRes = await api("GET", "/workspace/abc-all", { token: tokens[user] });
    assert.equal(webRes.status, 200, `${user} 应能查看 abc-all 工作区`);

    const v1Res = await v1Chat(keys[user], "abc-all", "企业系统统一账号生命周期与权限申请指南有什么要求？");
    assert.equal(v1Res.status, 200, `${user} 应能通过 /v1 对 abc-all 提问`);
    const text = v1Res.data?.textResponse || "";
    const hits = markersIn(text, ALL_MARKERS);
    assert.ok(hits.length >= 1, `${user} 查询 abc-all 应命中 ABCALL 编号，实际：${text.slice(0, 200)}`);
    assert.deepEqual(
      markersIn(text, [...RND_MARKERS, ...HR_MARKERS, ...SEC_MARKERS]),
      [],
      `abc-all 回答不应出现私有部门编号`
    );
    assertAllowedSources(resSources(v1Res), ["ABCALL-"], `${user}/abc-all`);
  }
});

function resSources(res) {
  return res?.data?.sources;
}
