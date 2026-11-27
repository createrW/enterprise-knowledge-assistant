/* eslint-env jest */
// Pinned documents are cited whole: they carry their docId (so the citation can
// be opened) and none of the storage details of the document file.
const fs = require("fs");
const os = require("os");
const path = require("path");

const STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pinned-docs-"));
process.env.STORAGE_DIR = STORAGE_DIR;

jest.mock("../../../models/documents", () => ({
  Document: { where: jest.fn() },
}));

const { Document } = require("../../../models/documents");
const { DocumentManager } = require("../../../utils/DocumentManager");

afterAll(() => fs.rmSync(STORAGE_DIR, { recursive: true, force: true }));

it("returns pinned documents with their docId and without storage details", async () => {
  const stored = {
    id: "file-uuid",
    title: "handbook.pdf",
    url: "file:///app/collector/hotdir/1732-handbook.pdf",
    published: "today",
    pageContent: "Pinned handbook text.",
    token_count_estimate: 5,
    pageOffsets: [{ page: 1, start: 0 }],
    originalPath: "originals/file-uuid.pdf",
  };
  const folder = path.join(STORAGE_DIR, "documents", "custom-documents");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "handbook.json"), JSON.stringify(stored));
  Document.where.mockResolvedValue([
    {
      docpath: "custom-documents/handbook.json",
      docId: "doc-pinned",
      pinned: true,
    },
  ]);

  const docs = await new DocumentManager({
    workspace: { id: 1 },
    maxTokens: 1000,
  }).pinnedDocs();

  const {
    pageOffsets: _pageOffsets,
    originalPath: _originalPath,
    ...shown
  } = stored;
  expect(docs).toEqual([
    { ...shown, url: "file://1732-handbook.pdf", docId: "doc-pinned" },
  ]);
});
