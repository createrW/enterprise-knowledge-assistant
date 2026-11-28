/* eslint-env jest */
// 真实的临时 LanceDB：Agent 记忆行（docId 带记忆标记）能被检索，不带标记、
// 也不在文档登记中的行仍被过滤（indexing-8）；任务被取消后不再调用嵌入服务，
// 也不写含正文的向量缓存（indexing-3）。
const fs = require("fs");
const os = require("os");
const path = require("path");

// 第一个用例要加载 LanceDB 的原生模块并在磁盘上建表：全量并行运行、缓存是冷的时候可能超过默认的 5 秒
jest.setTimeout(30_000);

const STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lance-memory-"));
process.env.STORAGE_DIR = STORAGE_DIR;
process.env.DOCUMENT_INDEX_EMBED_BATCH_SIZE = "2";

const mockVectors = [];
jest.mock("../../../../models/vectors", () => ({
  DocumentVectors: {
    bulkInsert: jest.fn(async (rows) => mockVectors.push(...rows)),
    where: jest.fn(async ({ docId }) =>
      mockVectors.filter((r) =>
        docId && typeof docId === "object"
          ? docId.in.includes(r.docId)
          : r.docId === docId
      )
    ),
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
const mockActiveDocIds = { current: new Set() };
jest.mock("../../../../utils/helpers/chat/sources", () => ({
  activeDocIdsForNamespace: jest.fn(async () => mockActiveDocIds.current),
  presentSource: jest.requireActual("../../../../utils/helpers/chat/sources")
    .presentSource,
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
const { LanceDb } = require("../../../../utils/vectorDbProviders/lance");
const {
  AGENT_MEMORY_DOC_PREFIX,
} = require("../../../../utils/helpers/agentMemory");

afterAll(() => {
  fs.rmSync(STORAGE_DIR, { recursive: true, force: true });
  delete process.env.DOCUMENT_INDEX_EMBED_BATCH_SIZE;
});

const provider = new LanceDb();
const doc = (docId, text) => ({
  docId,
  pageContent: text,
  title: "note.txt",
  url: "file://note.txt",
});

async function search(namespace) {
  const { client } = await provider.connect();
  return provider.similarityResponse({
    client,
    namespace,
    queryVector: [0.1, 0.5, 0.25],
    similarityThreshold: 0,
    topN: 10,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockActiveDocIds.current = new Set();
});

describe("agent memory rows", () => {
  it("are searchable although they are not registered workspace documents", async () => {
    const memoryId = `${AGENT_MEMORY_DOC_PREFIX}m-1`;
    await provider.addDocumentToNamespace(
      "ws-mem",
      doc(memoryId, "remember the deploy window is friday"),
      null,
      true
    );
    await provider.addDocumentToNamespace(
      "ws-mem",
      doc("orphan-doc", "text of a removed document"),
      null,
      true
    );
    mockActiveDocIds.current = new Set(["live-doc"]);
    await provider.addDocumentToNamespace(
      "ws-mem",
      doc("live-doc", "active document text"),
      null,
      true
    );

    const { contextTexts } = await search("ws-mem");
    const joined = contextTexts.join("\n");
    expect(joined).toMatch(/deploy window is friday/);
    expect(joined).toMatch(/active document text/);
    expect(joined).not.toMatch(/removed document/);
  });

  it("are searchable in a workspace with no documents at all", async () => {
    await provider.addDocumentToNamespace(
      "ws-mem-only",
      doc(`${AGENT_MEMORY_DOC_PREFIX}m-2`, "only a memory here"),
      null,
      true
    );
    const { contextTexts } = await search("ws-mem-only");
    expect(contextTexts.join("\n")).toMatch(/only a memory here/);
  });
});

describe("stopping an embed between batches", () => {
  const longText = Array.from({ length: 6 }, (_, i) =>
    `paragraph ${i} `.repeat(120)
  ).join("\n\n");

  it("stops calling the embedder once the job is cancelled and writes no cache", async () => {
    let checks = 0;
    const shouldStop = jest.fn(async () => ++checks > 1);
    const result = await provider.addDocumentToNamespace(
      "ws-stop",
      doc("doc-stop", longText),
      "custom-documents/stop.json",
      true,
      { shouldStop }
    );
    expect(result).toMatchObject({ vectorized: false, cancelled: true });
    expect(mockEmbedChunks).toHaveBeenCalledTimes(1);
    expect(storeVectorResult).not.toHaveBeenCalled();
  });

  it("embeds every batch and keeps vectors aligned with their text when not cancelled", async () => {
    const result = await provider.addDocumentToNamespace(
      "ws-batches",
      doc("doc-full", longText),
      "custom-documents/full.json",
      true,
      { shouldStop: async () => false }
    );
    expect(result).toEqual({ vectorized: true, error: null });
    expect(mockEmbedChunks.mock.calls.length).toBeGreaterThan(1);
    for (const [batch] of mockEmbedChunks.mock.calls)
      expect(batch.length).toBeLessThanOrEqual(2);
  });

  it("refuses to write when the embedder returns fewer vectors than chunks", async () => {
    mockEmbedChunks.mockImplementationOnce(async (chunks) =>
      chunks.slice(1).map(() => [0.1, 0.5, 0.25])
    );
    const result = await provider.addDocumentToNamespace(
      "ws-misaligned",
      doc("doc-mis", longText),
      null,
      true
    );
    expect(result.vectorized).toBe(false);
    expect(result.error).toMatch(/Could not embed document chunks/);
  });
});
