/* eslint-env jest */
// Uploaded files are kept as originals/<document id><extension> so citations can
// link back to them; nothing can be written outside that folder.
const fs = require("fs");
const os = require("os");
const path = require("path");

const STORAGE_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "collector-originals-")
);
process.env.STORAGE_DIR = STORAGE_DIR;

const mockWritten = [];
jest.mock("../../utils/files", () => {
  const actual = jest.requireActual("../../utils/files");
  return {
    ...actual,
    writeToServerDocuments: jest.fn(({ data }) => {
      mockWritten.push(data);
      return { ...data, location: `custom-documents/${data.id}.json` };
    }),
  };
});
jest.mock("../../utils/tokenizer", () => ({
  tokenizeString: (text) => text.length,
}));

const { retainOriginal, originalsFolder } = require("../../utils/files");
const asTxt = require("../../processSingleFile/convert/asTxt");

const ORIGINALS = path.join(STORAGE_DIR, "originals");

function upload(name, content = "On-call handbook. Marker TXT-4242.") {
  const hotdir = fs.mkdtempSync(path.join(STORAGE_DIR, "hotdir-"));
  const filePath = path.join(hotdir, name);
  fs.writeFileSync(filePath, content);
  return filePath;
}

afterAll(() => fs.rmSync(STORAGE_DIR, { recursive: true, force: true }));
beforeEach(() => (mockWritten.length = 0));

describe("retainOriginal", () => {
  it("copies the upload into the originals folder under the document id", () => {
    const source = upload("Handbook.PDF", "%PDF-1.4 fake");
    const kept = retainOriginal(source, "6f1c2a9e-0d6b-4e7f-9a51-1b2c3d4e5f60");

    expect(originalsFolder).toBe(ORIGINALS);
    expect(kept).toBe("originals/6f1c2a9e-0d6b-4e7f-9a51-1b2c3d4e5f60.pdf");
    expect(fs.readFileSync(path.join(STORAGE_DIR, kept), "utf8")).toBe(
      "%PDF-1.4 fake"
    );
  });

  it.each([["../escaped"], ["../../etc/passwd"], ["nested/id"], [""]])(
    "rejects the document id %p and writes nothing",
    (documentId) => {
      const before = fs.existsSync(ORIGINALS) ? fs.readdirSync(ORIGINALS) : [];
      expect(retainOriginal(upload("doc.txt"), documentId)).toBeNull();
      const after = fs.existsSync(ORIGINALS) ? fs.readdirSync(ORIGINALS) : [];
      expect(after).toEqual(before);
      expect(fs.existsSync(path.join(STORAGE_DIR, "escaped.txt"))).toBe(false);
    }
  );

  it("rejects files without a plain extension", () => {
    expect(retainOriginal(upload("README"), "abc-123")).toBeNull();
    expect(retainOriginal(upload("notes.t xt"), "abc-124")).toBeNull();
  });

  it("returns null instead of throwing when the upload cannot be read", () => {
    const missing = path.join(STORAGE_DIR, "missing.txt");
    expect(retainOriginal(missing, "abc-125")).toBeNull();
  });
});

describe("asTxt keeps uploaded originals", () => {
  it("records the original of an upload and keeps it readable after the upload is removed", async () => {
    const fullFilePath = upload("值班手册.txt");
    const result = await asTxt({ fullFilePath, filename: "值班手册.txt" });

    expect(result.success).toBe(true);
    const [data] = mockWritten;
    expect(data.url).toBe("file://值班手册.txt");
    expect(data.originalPath).toBe(`originals/${data.id}.txt`);
    expect(fs.existsSync(fullFilePath)).toBe(false); // the upload itself is trashed
    expect(
      fs.readFileSync(path.join(STORAGE_DIR, data.originalPath), "utf8")
    ).toBe("On-call handbook. Marker TXT-4242.");
  });

  it("keeps nothing for chat attachments or files read from a user path", async () => {
    await asTxt({
      fullFilePath: upload("attachment.txt"),
      filename: "attachment.txt",
      options: { parseOnly: true },
    });
    const localFile = upload("local.txt");
    await asTxt({
      fullFilePath: localFile,
      filename: "local.txt",
      options: { absolutePath: localFile },
    });

    expect(mockWritten).toHaveLength(2);
    for (const data of mockWritten) {
      expect(data.originalPath).toBeUndefined();
      expect(fs.existsSync(path.join(ORIGINALS, `${data.id}.txt`))).toBe(false);
    }
    expect(fs.existsSync(localFile)).toBe(true); // user files are never trashed
  });
});
