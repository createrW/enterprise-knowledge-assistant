/* eslint-env jest */
// U13（KTD26）：文档内容查看按“访问者加文档”每 10 分钟合并为一条审计事件，原件下载每次都记；
// 事件含用户、部门、文档、入口、key 前缀与关联 ID；合并表有上限；审计失败不影响读取。
jest.mock("../../../utils/prisma", () => ({
  event_logs: { create: jest.fn(async ({ data }) => ({ id: 1, ...data })) },
}));
const prisma = require("../../../utils/prisma");
const logger = require("../../../utils/logger");
const {
  recordDocumentAccess,
  MERGE_WINDOW_MS,
  MAX_ENTRIES,
  _recentViewCount,
  _resetRecentViews,
} = require("../../../utils/security/accessAudit");
const {
  createRequestContext,
  runWithContext,
} = require("../../../utils/observability/requestContext");

const access = (docId = "doc-1", document = {}) => ({
  workspace: { id: 3, slug: "rd", name: "研发部" },
  document: {
    docId,
    filename: "handbook.pdf-0b6c.json",
    metadata: JSON.stringify({ title: "员工手册.pdf" }),
    ...document,
  },
});
const alice = { id: 7, username: "alice" };
const T0 = Date.parse("2026-11-28T12:00:00Z");
const events = () =>
  prisma.event_logs.create.mock.calls.map(([{ data }]) => ({
    event: data.event,
    userId: data.userId,
    metadata: JSON.parse(data.metadata),
  }));

beforeEach(() => {
  jest.clearAllMocks();
  _resetRecentViews();
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("document access audit", () => {
  it("merges content views of the same user and document within 10 minutes", async () => {
    expect(await recordDocumentAccess("content_view", { user: alice, access: access(), surface: "web", now: T0 })).toBe(true);
    expect(await recordDocumentAccess("content_view", { user: alice, access: access(), surface: "web", now: T0 + 60_000 })).toBe(false);
    expect(await recordDocumentAccess("content_view", { user: alice, access: access(), surface: "web", now: T0 + MERGE_WINDOW_MS - 1 })).toBe(false);
    expect(events()).toHaveLength(1);
    // 窗口过后再记一条；其他文档、其他用户各自记录
    expect(await recordDocumentAccess("content_view", { user: alice, access: access(), surface: "web", now: T0 + MERGE_WINDOW_MS })).toBe(true);
    expect(await recordDocumentAccess("content_view", { user: alice, access: access("doc-2"), surface: "web", now: T0 })).toBe(true);
    expect(await recordDocumentAccess("content_view", { user: { id: 8, username: "bob" }, access: access(), surface: "web", now: T0 })).toBe(true);
    expect(events()).toHaveLength(4);
  });

  it("records views through different surfaces or keys separately", async () => {
    const view = (surface, keyPrefix = null) =>
      recordDocumentAccess("content_view", { user: alice, access: access(), surface, keyPrefix, now: T0 });
    expect(await view("web")).toBe(true);
    expect(await view("v1", "KEYAAAA1")).toBe(true);
    expect(await view("v1", "KEYBBBB2")).toBe(true);
    expect(await view("v1", "KEYAAAA1")).toBe(false);
    expect(await view("web")).toBe(false);
    expect(events().map((e) => [e.metadata.surface, e.metadata.apiKeyPrefix ?? null])).toEqual([
      ["web", null],
      ["v1", "KEYAAAA1"],
      ["v1", "KEYBBBB2"],
    ]);
  });

  it("records every original download", async () => {
    await recordDocumentAccess("original_download", { user: alice, access: access(), surface: "web", now: T0 });
    await recordDocumentAccess("original_download", { user: alice, access: access(), surface: "web", now: T0 + 1 });
    expect(events().map((e) => e.event)).toEqual([
      "document_original_downloaded",
      "document_original_downloaded",
    ]);
  });

  it("records the user, department, document, surface, key prefix and request id", async () => {
    const context = createRequestContext();
    await runWithContext(context, () =>
      recordDocumentAccess("content_view", {
        user: alice,
        access: access(),
        surface: "v1",
        keyPrefix: "ABCD1234-",
        now: T0,
      })
    );
    const [event] = events();
    expect(event).toMatchObject({
      event: "document_content_viewed",
      userId: 7,
      metadata: {
        workspace: "rd",
        workspaceName: "研发部",
        docId: "doc-1",
        document: "员工手册.pdf",
        surface: "v1",
        username: "alice",
        apiKeyPrefix: "ABCD1234-",
      },
    });
    expect(event.metadata.requestId).toBe(context.requestId);
  });

  it("names the document by its upload title, falling back to the stored file name", async () => {
    const download = (document) =>
      recordDocumentAccess("original_download", { user: alice, access: access("doc-9", document), surface: "web", now: T0 });
    await download({});
    await download({ metadata: "{not json" });
    await download({ metadata: null });
    expect(events().map((e) => e.metadata.document)).toEqual([
      "员工手册.pdf",
      "handbook.pdf-0b6c.json",
      "handbook.pdf-0b6c.json",
    ]);
  });

  it("keeps the merge table bounded", async () => {
    for (let i = 0; i <= MAX_ENTRIES; i += 1)
      await recordDocumentAccess("content_view", {
        user: { id: i },
        access: access(),
        surface: "web",
        now: T0 + i,
      });
    expect(_recentViewCount()).toBeLessThanOrEqual(MAX_ENTRIES);
  }, 60_000);

  it("reports false but still writes the structured log when the event table cannot be written", async () => {
    const structured = jest.spyOn(logger, "logStructured").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    prisma.event_logs.create.mockRejectedValueOnce(new Error("database is locked"));
    await expect(
      recordDocumentAccess("original_download", { user: alice, access: access(), surface: "web", now: T0 })
    ).resolves.toBe(false);
    expect(structured).toHaveBeenCalledWith(
      "info",
      "document_access",
      expect.objectContaining({ kind: "original_download", eventLogged: false, docId: "doc-1" })
    );
  });

  it("never throws when even the structured log fails", async () => {
    jest.spyOn(logger, "logStructured").mockImplementation(() => {
      throw new Error("log sink down");
    });
    jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      recordDocumentAccess("original_download", { user: alice, access: access(), surface: "web", now: T0 })
    ).resolves.toBe(false);
  });
});
