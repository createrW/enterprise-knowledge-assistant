// 引用详情、原文定位与原件下载（U11，Covers AE5、AE1）：
// 成员按引用的 docId 与偏移读取页文本和高亮位置，下载原件（attachment + nosniff）；
// 其他部门的文档、已删除的文档、移出成员后的文档，Web 与 /v1 一律 404，且与不存在的文档无法区分。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  api,
  apiBinary,
  login,
  USERS,
  nonce,
  userIdOf,
  adminGenerateApiKey,
  adminDeleteApiKey,
  createWorkspace,
  deleteWorkspace,
  uploadAndEmbed,
  waitForJob,
  webStreamChat,
} from "./lib/client.mjs";
import { makePdf } from "./lib/pdf.mjs";

const tag = nonce("cite").replace(/[^a-z0-9]/gi, "");
const PAGE_MARKERS = { 1: `CITEONE${tag}`, 2: `CITETWO${tag}`, 3: `CITETHREE${tag}` };
const SHORT_MARKER = `SHORTPDF${tag}`;
const TXT_MARKER = `TXTCITE${tag}`;
const HTML_MARKER = `HTMLCITE${tag}`;
const TITLES = {
  pdf: "引用定位.pdf",
  shortPdf: "跨页手册.pdf",
  txt: "偏移说明.txt",
  html: "网页片段.txt",
};

// 每页约 1300 字符（大于一个 chunk），标记放在各页中部。
function longPage(page) {
  return Array.from({ length: 22 }, (_, i) =>
    i === 11
      ? `Page ${page} cites ${PAGE_MARKERS[page]} in the middle of the page.`
      : `Page ${page} line ${i + 1}: incidents are escalated within fifteen minutes.`
  );
}
// 三页都很短，整份文档只切出一个跨页的 chunk。
const SHORT_PAGES = [
  ["Short page one: scope."],
  [`Short page two: ${SHORT_MARKER} sits here.`],
  ["Short page three: closing."],
];
const PDF_BYTES = makePdf([1, 2, 3].map(longPage));
const TXT_TEXT =
  "Preamble sentence. ".repeat(80) + `The cited passage ${TXT_MARKER} lives here. ` + "Trailing sentence. ".repeat(80);
const HTML_TEXT = `<html><body><script>alert("${HTML_MARKER}")</script></body></html>`;

let adminToken;
let aliceToken;
let aliceKey;
let workspace;
let financeDocId;
const docIds = {};
let citations = [];

const contentPath = (slug, docId, query = "") =>
  `/workspace/${slug}/documents/${encodeURIComponent(docId)}/content${query}`;
const originalPath = (slug, docId) => `/workspace/${slug}/documents/${encodeURIComponent(docId)}/original`;
const citeQuery = (c) => `?chunkStart=${c.chunkStart}&chunkEnd=${c.chunkEnd}`;
/** 引用 text 是 header + 正文；highlight 对应的是正文部分。 */
const chunkBody = (text) => text.split("</document_metadata>").pop().replace(/^\n+/, "");
const citationWith = (marker) => citations.find((c) => typeof c.text === "string" && c.text.includes(marker));

before(async () => {
  adminToken = await login(USERS.admin);
  aliceToken = await login(USERS.alice);
  const aliceId = await userIdOf(adminToken, "alice");
  aliceKey = await adminGenerateApiKey(adminToken, `e2e-cite-alice-${tag}`, aliceId);
  workspace = await createWorkspace(adminToken, `e2e-cite-${tag}`);
  await api("POST", `/workspace/${workspace.slug}/update`, { token: adminToken, json: { topN: 20 } });
  await api("POST", `/admin/workspaces/${workspace.id}/update-users`, {
    token: adminToken,
    json: { userIds: [aliceId] },
  });

  const uploads = [
    [TITLES.pdf, PDF_BYTES],
    [TITLES.shortPdf, makePdf(SHORT_PAGES)],
    [TITLES.txt, TXT_TEXT],
    [TITLES.html, HTML_TEXT],
  ];
  for (const [title, content] of uploads) {
    const { job } = await uploadAndEmbed(adminToken, workspace.slug, title, content);
    const done = await waitForJob(adminToken, workspace.slug, job.id);
    assert.equal(done.status, "succeeded", `${title}: ${JSON.stringify(done)}`);
  }

  const { data } = await api("GET", `/workspace/${workspace.slug}`, { token: adminToken });
  for (const doc of data.workspace.documents) docIds[JSON.parse(doc.metadata).title] = doc.docId;
  const finance = await api("GET", "/workspace/finance", { token: adminToken });
  financeDocId = finance.data.workspace.documents[0].docId;

  const prompt = `${Object.values(PAGE_MARKERS).join(" ")} ${SHORT_MARKER} ${TXT_MARKER} ${HTML_MARKER}`;
  const chat = await webStreamChat(aliceToken, workspace.slug, prompt);
  assert.equal(chat.status, 200);
  citations = chat.sources;
});

after(async () => {
  if (workspace) await deleteWorkspace(adminToken, workspace.slug);
  if (aliceKey) await adminDeleteApiKey(adminToken, aliceKey.id);
});

test("AE5：按引用读取该页文本，高亮位置正好是被引用的片段", async () => {
  const cited = citationWith(PAGE_MARKERS[2]);
  assert.ok(cited, "没有包含第 2 页标记的引用");
  assert.equal(cited.page, 2);
  assert.equal(cited.docId, docIds[TITLES.pdf]);

  const { status, data } = await api("GET", contentPath(workspace.slug, cited.docId, citeQuery(cited)), {
    token: aliceToken,
  });
  assert.equal(status, 200, JSON.stringify(data));
  assert.deepEqual(data.document, { docId: cited.docId, title: TITLES.pdf, original: { type: "pdf" } });
  assert.deepEqual(data.window.pages, { from: 2, to: 2 });
  assert.ok(data.window.text.includes(`Page 2 line 1:`) && !data.window.text.includes("Page 1 line"), "窗口应只含第 2 页");
  const { start, end } = data.window.highlight;
  assert.equal(data.window.text.slice(start, end), chunkBody(cited.text));
  assert.ok(data.window.text.slice(start, end).includes(PAGE_MARKERS[2]));
});

test("AE5：原件以附件下载，内容与上传一致，带 nosniff", async () => {
  const docId = docIds[TITLES.pdf];
  const res = await apiBinary(originalPath(workspace.slug, docId), { token: aliceToken });
  assert.equal(res.status, 200);
  assert.ok(res.body.equals(PDF_BYTES), "下载内容与上传的 PDF 不一致");
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  const disposition = res.headers.get("content-disposition");
  assert.match(disposition, /^attachment;/);
  assert.ok(disposition.includes(`filename*=UTF-8''${encodeURIComponent(TITLES.pdf)}`), disposition);
});

test("/v1 与 Web 返回相同的内容窗口和原件", async () => {
  const cited = citationWith(PAGE_MARKERS[3]);
  const query = citeQuery(cited);
  const web = await api("GET", contentPath(workspace.slug, cited.docId, query), { token: aliceToken });
  const v1 = await api("GET", `/v1${contentPath(workspace.slug, cited.docId, query)}`, { apiKey: aliceKey.secret });
  assert.equal(v1.status, 200, v1.text);
  assert.deepEqual(v1.data, web.data);
  assert.deepEqual(v1.data.window.pages, { from: 3, to: 3 });

  const original = await apiBinary(`/v1${originalPath(workspace.slug, cited.docId)}`, { apiKey: aliceKey.secret });
  assert.equal(original.status, 200);
  assert.ok(original.body.equals(PDF_BYTES));
  assert.equal(original.headers.get("x-content-type-options"), "nosniff");
});

test("跨页的 chunk：窗口覆盖起止各页，并给出页码范围", async () => {
  const cited = citationWith(SHORT_MARKER);
  assert.ok(cited, "没有短页 PDF 的引用");
  assert.equal(cited.page, 1, "跨页 chunk 的页码取起始页");
  const { status, data } = await api("GET", contentPath(workspace.slug, cited.docId, citeQuery(cited)), {
    token: aliceToken,
  });
  assert.equal(status, 200);
  assert.deepEqual(data.window.pages, { from: 1, to: 3 });
  for (const lines of SHORT_PAGES) assert.ok(data.window.text.includes(lines[0]));
  const { start, end } = data.window.highlight;
  assert.equal(data.window.text.slice(start, end), chunkBody(cited.text));
});

test("TXT 引用返回围绕 chunk 的字符窗口，不带页码", async () => {
  const cited = citationWith(TXT_MARKER);
  assert.ok(cited, "没有 TXT 引用");
  assert.equal(cited.page ?? null, null);
  const { status, data } = await api("GET", contentPath(workspace.slug, cited.docId, citeQuery(cited)), {
    token: aliceToken,
  });
  assert.equal(status, 200);
  assert.equal(data.window.pages, null);
  assert.equal(data.window.start, Math.max(0, cited.chunkStart - 600));
  assert.ok(data.window.end <= cited.chunkEnd + 600 && data.window.length === TXT_TEXT.length);
  const { start, end } = data.window.highlight;
  assert.equal(data.window.text.slice(start, end), chunkBody(cited.text));
});

test("含 HTML 的 TXT 原件作为纯文本附件下载，浏览器不会渲染", async () => {
  const res = await apiBinary(originalPath(workspace.slug, docIds[TITLES.html]), { token: aliceToken });
  assert.equal(res.status, 200);
  assert.equal(res.body.toString("utf8"), HTML_TEXT);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(res.headers.get("content-disposition"), /^attachment;/);
  assert.equal(res.headers.get("content-security-policy"), "sandbox");
});

test("AE1：按 docId 请求财务部文档，Web 与 /v1 都是 404，与不存在的文档无法区分", async () => {
  const missing = "00000000-0000-4000-8000-000000000000";
  for (const prefix of ["", "/v1"]) {
    const auth = prefix ? { apiKey: aliceKey.secret } : { token: aliceToken };
    const viaFinance = await api("GET", `${prefix}${contentPath("finance", financeDocId)}`, auth);
    assert.equal(viaFinance.status, 404, `${prefix || "web"} 经财务部工作区`);

    const foreign = await api("GET", `${prefix}${contentPath(workspace.slug, financeDocId)}`, auth);
    const absent = await api("GET", `${prefix}${contentPath(workspace.slug, missing)}`, auth);
    assert.equal(foreign.status, 404);
    assert.deepEqual([foreign.status, foreign.text], [absent.status, absent.text]);

    const foreignOriginal = await apiBinary(`${prefix}${originalPath(workspace.slug, financeDocId)}`, auth);
    const absentOriginal = await apiBinary(`${prefix}${originalPath(workspace.slug, missing)}`, auth);
    assert.equal(foreignOriginal.status, 404);
    assert.ok(foreignOriginal.body.equals(absentOriginal.body));

    const traversal = await api("GET", `${prefix}${contentPath(workspace.slug, "../../storage/originals")}`, auth);
    assert.equal(traversal.status, 404);
  }
});

test("未登录直接访问内容与原件接口被拒绝", async () => {
  const docId = docIds[TITLES.pdf];
  const web = await api("GET", contentPath(workspace.slug, docId));
  assert.equal(web.status, 401);
  const download = await apiBinary(originalPath(workspace.slug, docId));
  assert.equal(download.status, 401);
  const v1 = await api("GET", `/v1${contentPath(workspace.slug, docId)}`);
  assert.ok([401, 403].includes(v1.status), `v1 无 key：${v1.status}`);
  assert.ok(!web.text.includes("Page 1") && !v1.text.includes("Page 1"));
});

test("删除文档后，内容与原件立即 404", async () => {
  const docId = docIds[TITLES.txt];
  const { data } = await api("GET", `/workspace/${workspace.slug}`, { token: adminToken });
  const docpath = data.workspace.documents.find((d) => d.docId === docId).docpath;
  const removed = await api("POST", `/workspace/${workspace.slug}/update-embeddings`, {
    token: adminToken,
    json: { adds: [], deletes: [docpath] },
  });
  assert.equal(removed.status, 200, removed.text);

  assert.equal((await api("GET", contentPath(workspace.slug, docId), { token: aliceToken })).status, 404);
  assert.equal((await apiBinary(originalPath(workspace.slug, docId), { token: aliceToken })).status, 404);
  assert.equal(
    (await api("GET", `/v1${contentPath(workspace.slug, docId)}`, { apiKey: aliceKey.secret })).status,
    404
  );
});

test("移出工作区成员后，内容与原件立即 404", async () => {
  const docId = docIds[TITLES.pdf];
  assert.equal((await api("GET", contentPath(workspace.slug, docId), { token: aliceToken })).status, 200);
  await api("POST", `/admin/workspaces/${workspace.id}/update-users`, { token: adminToken, json: { userIds: [] } });

  assert.equal((await api("GET", contentPath(workspace.slug, docId), { token: aliceToken })).status, 404);
  assert.equal((await apiBinary(originalPath(workspace.slug, docId), { token: aliceToken })).status, 404);
  assert.equal(
    (await api("GET", `/v1${contentPath(workspace.slug, docId)}`, { apiKey: aliceKey.secret })).status,
    404
  );
});
