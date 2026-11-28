/* eslint-env jest */
// identity-6：替换上传在交给 collector 之前返回（404、400、409、collector 离线）
// 或抛出异常时，删除 multer 已经写进热目录的文件；交给 collector 之后由它负责。
const fs = require("fs");
const os = require("os");
const path = require("path");

jest.mock("../../../models/documents", () => ({
  Document: { get: jest.fn() },
}));
jest.mock("../../../models/documentIndexJob", () => ({
  DocumentIndexJob: {
    get: jest.fn(async () => null),
    activeStatuses: ["queued", "running"],
    present: jest.fn((job) => job),
    enqueue: jest.fn(async () => ({
      job: { id: 1, status: "queued" },
      created: true,
    })),
    operations: { replace: "replace" },
  },
}));
const mockCollector = { online: jest.fn(), processDocument: jest.fn() };
jest.mock("../../../utils/collectorApi", () => ({
  CollectorApi: jest.fn(() => mockCollector),
}));
jest.mock("../../../utils/EmbeddingWorkerManager", () => ({
  emitProgress: jest.fn(),
}));

const { Document } = require("../../../models/documents");
const { DocumentIndexJob } = require("../../../models/documentIndexJob");
const { enqueueReplacement } = require("../../../utils/DocumentIndexWorker");

const WORKSPACE = { id: 1, slug: "rd" };
const PREVIOUS = { docId: "doc-1", docpath: "custom-documents/spec.json" };
let hotdir;

function upload(name = "a1b2c3d4-spec-v2.txt") {
  const filePath = path.join(hotdir, name);
  fs.writeFileSync(filePath, "new version");
  return { path: filePath, filename: name, originalname: "spec-v2.txt" };
}

beforeEach(() => {
  jest.clearAllMocks();
  hotdir = fs.mkdtempSync(path.join(os.tmpdir(), "replace-hotdir-"));
  Document.get.mockResolvedValue(PREVIOUS);
  DocumentIndexJob.get.mockResolvedValue(null);
  mockCollector.online.mockResolvedValue(true);
  mockCollector.processDocument.mockResolvedValue({
    success: true,
    documents: [{ id: "doc-2", location: "custom-documents/spec-v2.json" }],
  });
});
afterEach(() => fs.rmSync(hotdir, { recursive: true, force: true }));

describe("enqueueReplacement upload cleanup", () => {
  it("removes the upload when the document to replace does not exist (404)", async () => {
    Document.get.mockResolvedValue(null);
    const file = upload();
    const result = await enqueueReplacement(WORKSPACE, {
      replaces: "custom-documents/missing.json",
      file,
    });
    expect(result.status).toBe(404);
    expect(fs.existsSync(file.path)).toBe(false);
  });

  it("removes the upload when a new version is already being indexed (409)", async () => {
    DocumentIndexJob.get.mockResolvedValue({ id: 3, status: "queued" });
    const file = upload();
    const result = await enqueueReplacement(WORKSPACE, {
      replaces: PREVIOUS.docpath,
      file,
    });
    expect(result.status).toBe(409);
    expect(fs.existsSync(file.path)).toBe(false);
  });

  it("removes the upload when the collector is offline", async () => {
    mockCollector.online.mockResolvedValue(false);
    const file = upload();
    const result = await enqueueReplacement(WORKSPACE, {
      replaces: PREVIOUS.docpath,
      file,
    });
    expect(result.status).toBe(500);
    expect(mockCollector.processDocument).not.toHaveBeenCalled();
    expect(fs.existsSync(file.path)).toBe(false);
  });

  it("removes the upload when a lookup throws", async () => {
    Document.get.mockRejectedValue(new Error("SQLITE_BUSY"));
    const file = upload();
    await expect(
      enqueueReplacement(WORKSPACE, { replaces: PREVIOUS.docpath, file })
    ).rejects.toThrow("SQLITE_BUSY");
    expect(fs.existsSync(file.path)).toBe(false);
  });

  it("leaves the file to the collector once it has been handed over", async () => {
    mockCollector.processDocument.mockResolvedValue({
      success: false,
      reason: "unsupported",
    });
    const file = upload();
    const result = await enqueueReplacement(WORKSPACE, {
      replaces: PREVIOUS.docpath,
      file,
    });
    expect(result.status).toBe(500);
    expect(mockCollector.processDocument).toHaveBeenCalledWith(
      file.filename,
      {},
      { originalFilename: "spec-v2.txt" }
    );
    expect(fs.existsSync(file.path)).toBe(true);
  });

  it("only removes the file multer created for this request", async () => {
    Document.get.mockResolvedValue(null);
    const file = upload();
    const result = await enqueueReplacement(WORKSPACE, {
      replaces: "x",
      file: { ...file, filename: "something-else.txt" },
    });
    expect(result.status).toBe(404);
    expect(fs.existsSync(file.path)).toBe(true);
  });

  it("without a file returns 400 and touches nothing", async () => {
    const result = await enqueueReplacement(WORKSPACE, {
      replaces: PREVIOUS.docpath,
      file: undefined,
    });
    expect(result.status).toBe(400);
  });
});

describe("concurrent replacements of the same version (identity-7, indexing-14)", () => {
  it("accepts one and answers the other with 409 before calling the collector", async () => {
    let releaseParse;
    mockCollector.processDocument.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseParse = () =>
            resolve({
              success: true,
              documents: [
                { id: "doc-2", location: "custom-documents/v2.json" },
              ],
            });
        })
    );
    const first = enqueueReplacement(WORKSPACE, {
      replaces: PREVIOUS.docpath,
      file: upload("aaaa1111-v2.txt"),
    });
    const secondFile = upload("bbbb2222-v2.txt");
    const second = enqueueReplacement(WORKSPACE, {
      replaces: PREVIOUS.docpath,
      file: secondFile,
    });

    const secondResult = await second;
    expect(secondResult.status).toBe(409);
    expect(mockCollector.processDocument).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(secondFile.path)).toBe(false);

    releaseParse();
    expect((await first).status).toBe(200);
  });

  it("answers 409 when the queue already holds another replacement of that version", async () => {
    DocumentIndexJob.enqueue.mockResolvedValueOnce({
      job: { id: 8, status: "queued" },
      created: false,
    });
    const result = await enqueueReplacement(WORKSPACE, {
      replaces: PREVIOUS.docpath,
      file: upload(),
    });
    expect(result).toMatchObject({ status: 409, job: { id: 8 } });
  });

  it("releases the reservation so a later replacement can go ahead", async () => {
    const one = await enqueueReplacement(WORKSPACE, {
      replaces: PREVIOUS.docpath,
      file: upload("cccc3333-v2.txt"),
    });
    DocumentIndexJob.enqueue.mockResolvedValueOnce({
      job: { id: 2, status: "queued" },
      created: true,
    });
    const two = await enqueueReplacement(WORKSPACE, {
      replaces: PREVIOUS.docpath,
      file: upload("dddd4444-v2.txt"),
    });
    expect([one.status, two.status]).toEqual([200, 200]);
  });
});
