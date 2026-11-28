/* eslint-env jest */
// 删除工作区时索引尝试正在进行（spec-debug 回归）。真实的临时 LanceDB、真实的任务 model
// （内存 prisma 替身）与桩化的嵌入服务：嵌入请求进行中，管理员删除工作区——任务行随工作区级联删除，
// 命名空间被删表。嵌入返回后，这次尝试不得重建该命名空间（重建的表里有部门文档的正文，
// LanceDB 的删除只是标记，旧版本中仍能读出），也不得写入含正文的向量缓存或向量记录。
const fs = require("fs");
const os = require("os");
const path = require("path");

jest.setTimeout(30_000);

const STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lance-deleted-ws-"));
process.env.STORAGE_DIR = STORAGE_DIR;

const mockJobs = new Map();
jest.mock("../../../../utils/prisma", () => ({
  document_index_jobs: {
    findUnique: jest.fn(async ({ where }) => {
      const job = mockJobs.get(where.id);
      return job ? { ...job } : null;
    }),
  },
}));
jest.mock("../../../../models/vectors", () => ({
  DocumentVectors: {
    bulkInsert: jest.fn(async () => true),
    where: jest.fn(async () => []),
  },
}));
jest.mock("../../../../models/systemSettings", () => ({
  SystemSettings: {
    getValueOrFallback: jest.fn(async (_clause, fallback) => fallback ?? 1000),
  },
}));
jest.mock("../../../../utils/files", () => ({
  storeVectorResult: jest.fn(async () => true),
  cachedVectorInformation: jest.fn(async () => ({ exists: false, chunks: [] })),
}));
const mockEmbedChunks = jest.fn(async (chunks) =>
  chunks.map(() => [0.1, 0.5, 0.25])
);
jest.mock("../../../../utils/helpers", () => ({
  toChunks: (arr, size) => {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  },
  getEmbeddingEngineSelection: () => ({
    embeddingMaxChunkLength: 1000,
    embedChunks: mockEmbedChunks,
  }),
}));

const { storeVectorResult } = require("../../../../utils/files");
const { DocumentVectors } = require("../../../../models/vectors");
const { DocumentIndexJob } = require("../../../../models/documentIndexJob");
const { LanceDb } = require("../../../../utils/vectorDbProviders/lance");

afterAll(() => {
  fs.rmSync(STORAGE_DIR, { recursive: true, force: true });
});

const provider = new LanceDb();
const doc = (docId, text) => ({
  docId,
  pageContent: text,
  title: "note.txt",
  url: "file://note.txt",
});

beforeEach(() => {
  jest.clearAllMocks();
  mockJobs.clear();
});

it("does not recreate a namespace dropped by a workspace deletion while the embedding was in flight", async () => {
  const namespace = "ws-deleted";
  // 工作区原有一份文档，命名空间已存在
  await provider.addDocumentToNamespace(
    namespace,
    doc("doc-old", "早先入库的部门文档。"),
    null,
    true,
    { shouldStop: async () => false }
  );
  expect(await provider.hasNamespace(namespace)).toBe(true);
  jest.clearAllMocks();

  const jobId = 7;
  mockJobs.set(jobId, { cancelRequested: false, status: "processing" });
  mockEmbedChunks.mockImplementationOnce(async (chunks) => {
    // 嵌入请求进行中：删除工作区。任务行随工作区级联删除，接口随后删除命名空间
    mockJobs.delete(jobId);
    await provider["delete-namespace"]({ namespace });
    return chunks.map(() => [0.1, 0.5, 0.25]);
  });

  const result = await provider.addDocumentToNamespace(
    namespace,
    doc("doc-racing", "部门机密段落 DEL-RACE-MARKER，删除工作区后不应留在磁盘上。"),
    "custom-documents/racing.json",
    true,
    { shouldStop: () => DocumentIndexJob.isCancelRequested(jobId) }
  );

  expect(result).toMatchObject({ vectorized: false, cancelled: true });
  expect(await provider.hasNamespace(namespace)).toBe(false);
  expect(storeVectorResult).not.toHaveBeenCalled();
  expect(DocumentVectors.bulkInsert).not.toHaveBeenCalled();
});

it("keeps indexing when the job still exists and was not cancelled", async () => {
  const jobId = 8;
  mockJobs.set(jobId, { cancelRequested: false, status: "processing" });
  const result = await provider.addDocumentToNamespace(
    "ws-alive",
    doc("doc-alive", "仍在使用的工作区中的文档。"),
    "custom-documents/alive.json",
    true,
    { shouldStop: () => DocumentIndexJob.isCancelRequested(jobId) }
  );
  expect(result).toEqual({ vectorized: true, error: null });
  expect(await provider.hasNamespace("ws-alive")).toBe(true);
  expect(storeVectorResult).toHaveBeenCalledTimes(1);
});
