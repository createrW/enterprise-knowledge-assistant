/* eslint-env jest */
// Original uploads are kept next to their document files and deleted with them;
// a document file can never point the server outside the originals folder.
const fs = require("fs");
const os = require("os");
const path = require("path");

const STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "server-originals-"));
process.env.STORAGE_DIR = STORAGE_DIR;

jest.mock("../../../models/workspace", () => ({
  Workspace: { where: jest.fn(async () => []) },
}));
jest.mock("../../../models/documents", () => ({
  Document: { removeDocuments: jest.fn() },
}));

const {
  purgeSourceDocument,
  originalFilePath,
  originalsPath,
} = require("../../../utils/files");
const { purgeFolder } = require("../../../utils/files/purgeDocument");

const DOCUMENTS = path.join(STORAGE_DIR, "documents");
const ORIGINALS = path.join(STORAGE_DIR, "originals");

function writeDocument(location, data) {
  const filePath = path.join(DOCUMENTS, location);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ pageContent: "text", ...data }));
  return filePath;
}

function writeOriginal(name) {
  fs.mkdirSync(ORIGINALS, { recursive: true });
  const filePath = path.join(ORIGINALS, name);
  fs.writeFileSync(filePath, "original bytes");
  return filePath;
}

afterAll(() => fs.rmSync(STORAGE_DIR, { recursive: true, force: true }));

describe("originalFilePath", () => {
  it("resolves recorded originals inside the originals folder only", () => {
    expect(originalsPath).toBe(ORIGINALS);
    expect(originalFilePath("originals/abc.pdf")).toBe(
      path.join(ORIGINALS, "abc.pdf")
    );
    // Only the file name of a recorded path is ever used.
    expect(originalFilePath("originals/../../etc/passwd")).toBe(
      path.join(ORIGINALS, "passwd")
    );
    expect(originalFilePath("..")).toBeNull();
    expect(originalFilePath("")).toBeNull();
    expect(originalFilePath(null)).toBeNull();
    expect(originalFilePath(42)).toBeNull();
  });
});

describe("purging documents deletes their originals", () => {
  it("removes the original together with its document file", async () => {
    const original = writeOriginal("doc-a.pdf");
    const other = writeOriginal("doc-b.pdf");
    const documentFile = writeDocument("custom-documents/a.json", {
      originalPath: "originals/doc-a.pdf",
    });

    await purgeSourceDocument("custom-documents/a.json");

    expect(fs.existsSync(documentFile)).toBe(false);
    expect(fs.existsSync(original)).toBe(false);
    expect(fs.existsSync(other)).toBe(true);
  });

  it("still removes document files that have no original or a bogus one", async () => {
    const bystander = writeDocument("custom-documents/bystander.json", {});
    const plain = writeDocument("custom-documents/plain.json", {});
    const bogus = writeDocument("custom-documents/bogus.json", {
      originalPath: "originals/../documents/custom-documents/bystander.json",
    });

    await purgeSourceDocument("custom-documents/plain.json");
    await purgeSourceDocument("custom-documents/bogus.json");

    expect(fs.existsSync(plain)).toBe(false);
    expect(fs.existsSync(bogus)).toBe(false);
    expect(fs.existsSync(bystander)).toBe(true);
  });

  it("removes the originals of every document in a purged folder", async () => {
    const first = writeOriginal("folder-1.txt");
    const second = writeOriginal("folder-2.pdf");
    writeDocument("team-folder/one.json", {
      originalPath: "originals/folder-1.txt",
    });
    writeDocument("team-folder/two.json", {
      originalPath: "originals/folder-2.pdf",
    });
    writeDocument("custom-documents/keep.json", {});

    await purgeFolder("team-folder");

    expect(fs.existsSync(path.join(DOCUMENTS, "team-folder"))).toBe(false);
    expect(fs.existsSync(first)).toBe(false);
    expect(fs.existsSync(second)).toBe(false);
  });
});
