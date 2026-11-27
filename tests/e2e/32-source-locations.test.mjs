// 引用定位元数据（U10）：上传的 PDF 经 collector 记录页码偏移，每个 chunk 带页码和正文偏移；
// Web 流式、/v1 和历史记录返回的引用都带这些字段，且不含服务器路径和内部字段。
// PDF 每页比一个 chunk 长，chunk 不会跨页，因此每个标记所在 chunk 的页码就是标记所在页。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  api,
  login,
  USERS,
  nonce,
  adminGenerateApiKey,
  adminDeleteApiKey,
  createWorkspace,
  deleteWorkspace,
  uploadAndEmbed,
  waitForJob,
  webStreamChat,
  v1Chat,
} from "./lib/client.mjs";
import { makePdf } from "./lib/pdf.mjs";

const tag = nonce();
const MARKERS = { 1: `PGONE${tag}`, 2: `PGTWO${tag}`, 3: `PGTHREE${tag}` };
const TXT_MARKER = `TXTLOC${tag}`;
const PDF_TITLE = "页码测试.pdf";
const TXT_TITLE = "偏移测试.txt";

// 每页 22 行、约 1300 个字符（大于默认 chunk 长度 1000），标记放在每页不同的行。
function pageLines(page) {
  const markerLine = { 1: 3, 2: 12, 3: 18 }[page];
  return Array.from({ length: 22 }, (_, i) =>
    i === markerLine
      ? `Page ${page} marker ${MARKERS[page]} appears on this line only.`
      : `Page ${page} line ${i + 1}: on-call engineers acknowledge alerts quickly.`
  );
}

let adminToken;
let adminKey;
let workspace;

before(async () => {
  adminToken = await login(USERS.admin);
  adminKey = await adminGenerateApiKey(adminToken, `e2e-locations-${tag}`);
  workspace = await createWorkspace(adminToken, `e2e-locations-${tag}`);
  // Return every chunk so each marker's chunk is cited regardless of ranking.
  await api("POST", `/workspace/${workspace.slug}/update`, { token: adminToken, json: { topN: 20 } });

  const pdf = await uploadAndEmbed(adminToken, workspace.slug, PDF_TITLE, makePdf([1, 2, 3].map(pageLines)));
  const txt = await uploadAndEmbed(
    adminToken,
    workspace.slug,
    TXT_TITLE,
    `Offsets handbook. Marker ${TXT_MARKER} sits in a text file without pages.`
  );
  for (const { job } of [pdf, txt]) {
    const done = await waitForJob(adminToken, workspace.slug, job.id);
    assert.equal(done.status, "succeeded", JSON.stringify(done));
  }
});

after(async () => {
  if (workspace) await deleteWorkspace(adminToken, workspace.slug);
  if (adminKey) await adminDeleteApiKey(adminToken, adminKey.id);
});

/** 检查一组引用：PDF 标记的页码、TXT 无页码、偏移合法、没有服务器路径和内部字段。 */
function assertLocatedSources(sources, where) {
  const pdfSources = sources.filter((s) => s.title === PDF_TITLE);
  const txtSources = sources.filter((s) => s.title === TXT_TITLE);
  assert.ok(pdfSources.length >= 3, `${where}: PDF 引用不足 ${JSON.stringify(sources.map((s) => s.title))}`);
  assert.equal(txtSources.length, 1, `${where}: 缺少 TXT 引用`);

  for (const [page, marker] of Object.entries(MARKERS)) {
    const cited = pdfSources.find((s) => s.text.includes(marker));
    assert.ok(cited, `${where}: 没有包含 ${marker} 的引用`);
    assert.equal(cited.page, Number(page), `${where}: ${marker} 应在第 ${page} 页`);
  }
  for (const source of [...pdfSources, ...txtSources]) {
    assert.ok(source.docId, `${where}: 引用缺少 docId`);
    assert.ok(Number.isInteger(source.chunkStart) && source.chunkEnd > source.chunkStart, `${where}: 偏移无效 ${JSON.stringify(source)}`);
    assert.equal(source.url, `file://${source.title}`);
    assert.equal("pageOffsets" in source || "originalPath" in source, false, `${where}: 引用含内部字段`);
  }
  assert.equal(txtSources[0].page ?? null, null, `${where}: TXT 引用不应有页码`);
  const serialized = JSON.stringify(sources);
  for (const leak of ["hotdir", "/app/", "/storage/"]) assert.ok(!serialized.includes(leak), `${where}: 引用含服务器路径 ${leak}`);
}

test("Web 流式聊天返回的引用带页码与偏移，且不含服务器路径", async () => {
  const prompt = `Where are ${MARKERS[1]} ${MARKERS[2]} ${MARKERS[3]} and ${TXT_MARKER}? web-${tag}`;
  const chat = await webStreamChat(adminToken, workspace.slug, prompt);
  assert.equal(chat.status, 200);
  assert.equal(chat.error, null);
  assertLocatedSources(chat.sources, "web");
});

test("/v1 聊天返回同样的引用定位字段", async () => {
  const prompt = `Where are ${MARKERS[1]} ${MARKERS[2]} ${MARKERS[3]} and ${TXT_MARKER}? v1-${tag}`;
  const { status, data } = await v1Chat(adminKey.secret, workspace.slug, prompt);
  assert.equal(status, 200, JSON.stringify(data));
  assertLocatedSources(data.sources, "v1");
});

test("历史记录中保存的引用保留页码与偏移", async () => {
  const { status, data } = await api("GET", `/workspace/${workspace.slug}/chats`, { token: adminToken });
  assert.equal(status, 200);
  const stored = data.history.filter((m) => m.role === "assistant" && Array.isArray(m.sources) && m.sources.length);
  assert.ok(stored.length >= 1, "历史中没有带引用的回答");
  for (const message of stored) assertLocatedSources(message.sources, "history");
});
