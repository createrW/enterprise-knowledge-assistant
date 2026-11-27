/* eslint-env jest */
// The citation viewer's document access: one rule for Web and /v1 (workspace
// member + document active in it, every failure alike), the cited window of text,
// and originals sent as downloads that are never rendered.
const fs = require("fs");
const os = require("os");
const path = require("path");

const STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "document-access-"));
process.env.STORAGE_DIR = STORAGE_DIR;

jest.mock("../../models/workspace", () => ({
  Workspace: { get: jest.fn(), getWithUser: jest.fn() },
}));
jest.mock("../../models/documents", () => ({
  Document: { get: jest.fn() },
}));
jest.mock("../../utils/files", () => ({
  ...jest.requireActual("../../utils/files"),
  fileData: jest.fn(),
}));

const { Workspace } = require("../../models/workspace");
const { Document } = require("../../models/documents");
const { fileData } = require("../../utils/files");
const {
  canAccessDocument,
  contentWindow,
  documentContent,
  documentOriginal,
  sendOriginal,
} = require("../../utils/documentAccess");

afterAll(() => fs.rmSync(STORAGE_DIR, { recursive: true, force: true }));
beforeEach(() => jest.clearAllMocks());

const workspace = { id: 7, slug: "rd" };
const alice = { id: 2, role: "default" };

describe("canAccessDocument", () => {
  it("returns the workspace and the document when the member's workspace has it active", async () => {
    const document = { docId: "doc-a", docpath: "custom-documents/a.json" };
    Workspace.getWithUser.mockResolvedValue(workspace);
    Document.get.mockResolvedValue(document);

    const access = await canAccessDocument({
      user: alice,
      multiUser: true,
      slug: "rd",
      docId: "doc-a",
    });

    expect(access).toEqual({ workspace, document });
    expect(Workspace.getWithUser).toHaveBeenCalledWith(alice, { slug: "rd" });
    expect(Document.get).toHaveBeenCalledWith({
      workspaceId: 7,
      docId: "doc-a",
    });
  });

  it("answers null alike for non-members, inactive documents and incomplete requests", async () => {
    Workspace.getWithUser.mockResolvedValueOnce(null);
    expect(
      await canAccessDocument({
        user: alice,
        multiUser: true,
        slug: "finance",
        docId: "doc-b",
      })
    ).toBeNull();

    Workspace.getWithUser.mockResolvedValueOnce(workspace);
    Document.get.mockResolvedValueOnce(null); // finance docId asked through R&D
    expect(
      await canAccessDocument({
        user: alice,
        multiUser: true,
        slug: "rd",
        docId: "doc-b",
      })
    ).toBeNull();

    jest.clearAllMocks();
    expect(
      await canAccessDocument({
        user: null,
        multiUser: true,
        slug: "rd",
        docId: "x",
      })
    ).toBeNull();
    expect(
      await canAccessDocument({ user: alice, multiUser: true, slug: "rd" })
    ).toBeNull();
    expect(
      await canAccessDocument({ user: alice, multiUser: true, docId: "x" })
    ).toBeNull();
    expect(Workspace.getWithUser).not.toHaveBeenCalled();
    expect(Document.get).not.toHaveBeenCalled();
  });

  it("resolves the workspace without a user in single-user mode", async () => {
    Workspace.get.mockResolvedValue(workspace);
    Document.get.mockResolvedValue({ docId: "doc-a" });
    await canAccessDocument({ multiUser: false, slug: "rd", docId: "doc-a" });
    expect(Workspace.get).toHaveBeenCalledWith({ slug: "rd" });
    expect(Workspace.getWithUser).not.toHaveBeenCalled();
  });
});

describe("contentWindow", () => {
  const pages = [
    "Page one: on-call scope and duties.",
    "Page two: escalation. Marker RD-7731 is here.",
    "Page three: closing the incident.",
  ];
  const pageContent = pages.join("\n\n");
  const pageOffsets = pages.map((_, i) => ({
    page: i + 1,
    start: pages.slice(0, i).reduce((sum, page) => sum + page.length + 2, 0),
  }));
  const pdf = { pageContent, pageOffsets };
  const highlighted = (window) =>
    window.text.slice(window.highlight.start, window.highlight.end);

  it("returns the page holding the cited chunk and highlights exactly the chunk", () => {
    const chunkStart = pageContent.indexOf("Marker");
    const chunkEnd = pageContent.indexOf(" is here.");
    const window = contentWindow(pdf, { chunkStart, chunkEnd });

    expect(window.text).toBe(pages[1]);
    expect(window.pages).toEqual({ from: 2, to: 2 });
    expect([window.start, window.end]).toEqual([
      pageOffsets[1].start,
      pageOffsets[1].start + pages[1].length,
    ]);
    expect(highlighted(window)).toBe("Marker RD-7731");
    expect(window.length).toBe(pageContent.length);
  });

  it("covers every page a chunk crossing pages touches", () => {
    const chunkStart = pageContent.indexOf("duties");
    const chunkEnd = pageContent.indexOf("escalation") + "escalation".length;
    const window = contentWindow(pdf, { chunkStart, chunkEnd });

    expect(window.pages).toEqual({ from: 1, to: 2 });
    expect(window.text).toBe(`${pages[0]}\n\n${pages[1]}`);
    expect(highlighted(window)).toBe(pageContent.slice(chunkStart, chunkEnd));
  });

  it("shows the requested page, or the first page, when no chunk is given", () => {
    expect(contentWindow(pdf, { page: "3" })).toMatchObject({
      text: pages[2],
      pages: { from: 3, to: 3 },
      highlight: null,
    });
    expect(contentWindow(pdf, { page: 99 }).text).toBe(pages[0]);
  });

  it.each([
    [{ chunkStart: 0, chunkEnd: pageContent.length + 1 }],
    [{ chunkStart: -1, chunkEnd: 5 }],
    [{ chunkStart: 9, chunkEnd: 9 }],
    [{ chunkStart: "a", chunkEnd: "b" }],
    [{ chunkStart: 1.5, chunkEnd: 4 }],
  ])("ignores offsets outside the document %p", (cite) => {
    const window = contentWindow(pdf, cite);
    expect(window.highlight).toBeNull();
    expect(window.text).toBe(pages[0]);
  });

  it("shows a window of characters around the chunk of a document without pages", () => {
    const text = "x".repeat(2000) + "CITED PASSAGE" + "y".repeat(3000);
    const chunkStart = 2000;
    const chunkEnd = chunkStart + "CITED PASSAGE".length;
    const window = contentWindow(
      { pageContent: text },
      { chunkStart: String(chunkStart), chunkEnd: String(chunkEnd) }
    );

    expect(window.pages).toBeNull();
    expect([window.start, window.end]).toEqual([
      chunkStart - 600,
      chunkEnd + 600,
    ]);
    expect(highlighted(window)).toBe("CITED PASSAGE");

    const early = contentWindow(
      { pageContent: text },
      { chunkStart: 10, chunkEnd: 20 }
    );
    expect(early.start).toBe(0);
    expect(early.highlight).toEqual({ start: 10, end: 20 });
  });
});

describe("documents and their originals", () => {
  const originals = path.join(STORAGE_DIR, "originals");
  const document = { docId: "doc-a", docpath: "custom-documents/a.json" };
  function keepOriginal(name, content = "original") {
    fs.mkdirSync(originals, { recursive: true });
    fs.writeFileSync(path.join(originals, name), content);
  }

  it("describes the document and its kept original", async () => {
    keepOriginal("doc-a.pdf");
    fileData.mockResolvedValue({
      title: "研发部值班手册.pdf",
      pageContent: "page text",
      pageOffsets: [{ page: 1, start: 0 }],
      originalPath: "originals/doc-a.pdf",
    });

    const content = await documentContent(document, {});
    expect(content.document).toEqual({
      docId: "doc-a",
      title: "研发部值班手册.pdf",
      original: { type: "pdf" },
    });
    expect(content.window.text).toBe("page text");

    expect(await documentOriginal(document)).toEqual({
      filePath: path.join(originals, "doc-a.pdf"),
      extension: ".pdf",
      filename: "研发部值班手册.pdf",
      contentType: "application/pdf",
    });
  });

  it("sends TXT originals as plain text and names files after the document", async () => {
    keepOriginal("doc-t.txt", "<html><script>alert(1)</script></html>");
    fileData.mockResolvedValue({
      title: "notes",
      pageContent: "text",
      originalPath: "originals/doc-t.txt",
    });
    expect(await documentOriginal(document)).toMatchObject({
      filename: "notes.txt",
      contentType: "text/plain; charset=utf-8",
    });
  });

  it("has no original when none was kept or the file is gone, and no content without a document file", async () => {
    fileData.mockResolvedValue({ title: "raw", pageContent: "text" });
    expect(await documentOriginal(document)).toBeNull();
    expect((await documentContent(document, {})).document.original).toBeNull();

    fileData.mockResolvedValue({
      title: "gone",
      pageContent: "text",
      originalPath: "originals/missing.pdf",
    });
    expect(await documentOriginal(document)).toBeNull();

    fileData.mockRejectedValue(new Error("ENOENT"));
    expect(await documentContent(document, {})).toBeNull();
    expect(await documentOriginal(document)).toBeNull();
  });

  it("sends originals as attachments that browsers never sniff or render", () => {
    const response = { download: jest.fn() };
    sendOriginal(response, {
      filePath: "/storage/originals/doc-t.txt",
      filename: "notes.txt",
      contentType: "text/plain; charset=utf-8",
    });

    const [filePath, filename, options] = response.download.mock.calls[0];
    expect([filePath, filename, options.root]).toEqual([
      "doc-t.txt",
      "notes.txt",
      "/storage/originals",
    ]);
    expect(options.dotfiles).toBe("deny");
    expect(options.headers).toEqual({
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
      "Cache-Control": "private, no-store",
    });
  });

  it("serves originals even when storage sits under a hidden folder", async () => {
    const express = require("express");
    const fs = require("fs");
    const os = require("os");
    const path = require("path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-access-"));
    const originals = path.join(dir, ".storage", "originals");
    fs.mkdirSync(originals, { recursive: true });
    fs.writeFileSync(path.join(originals, "doc-t.txt"), "hello");
    const app = express();
    app.get("/original", (_request, response) =>
      sendOriginal(response, {
        filePath: path.join(originals, "doc-t.txt"),
        filename: "notes.txt",
        contentType: "text/plain; charset=utf-8",
      })
    );
    const server = app.listen(0);
    try {
      const res = await fetch(
        `http://127.0.0.1:${server.address().port}/original`
      );
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("hello");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
