/* eslint-env jest */
// LanceDB provider against a real, temporary LanceDB: chunks carry their docId and
// location (page, offsets), a document's chunks can be removed by docId (even
// without document_vectors rows), and tables created before those columns existed
// are upgraded on write.
const fs = require("fs");
const os = require("os");
const path = require("path");

const STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lance-provider-"));
process.env.STORAGE_DIR = STORAGE_DIR;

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
jest.mock("../../../../utils/helpers/chat/sources", () => ({
  activeDocIdsForNamespace: jest.fn(async () => new Set()),
  presentSource: jest.requireActual("../../../../utils/helpers/chat/sources")
    .presentSource,
}));
jest.mock("../../../../utils/helpers", () => ({
  toChunks: (arr, size) => {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  },
  getEmbeddingEngineSelection: () => ({
    embeddingMaxChunkLength: 1000,
    embedChunks: async (chunks) => chunks.map((_, i) => [i + 0.1, 0.5, 0.25]),
  }),
}));

const lancedb = require("@lancedb/lancedb");
const { LanceDb } = require("../../../../utils/vectorDbProviders/lance");

afterAll(() => fs.rmSync(STORAGE_DIR, { recursive: true, force: true }));

const provider = new LanceDb();
const doc = (docId, text) => ({
  docId,
  pageContent: text,
  title: "handbook.txt",
  url: "file://handbook.txt",
});

// Always read the latest table version (the provider writes through its own connection).
async function count(namespace, filter) {
  const client = await lancedb.connect(path.resolve(STORAGE_DIR, "lancedb"), {
    readConsistencyInterval: 0,
  });
  return (await client.openTable(namespace)).countRows(filter);
}

async function fieldNames(namespace) {
  const client = await lancedb.connect(path.resolve(STORAGE_DIR, "lancedb"));
  const schema = await (await client.openTable(namespace)).schema();
  return schema.fields.map((f) => f.name);
}

it("stores the docId on every chunk and removes a document's chunks by it", async () => {
  const result = await provider.addDocumentToNamespace(
    "ws-a",
    doc("doc-1", "first document text"),
    "custom-documents/one.json"
  );
  expect(result).toEqual({ vectorized: true, error: null });
  await provider.addDocumentToNamespace(
    "ws-a",
    doc("doc-2", "second document text"),
    "custom-documents/two.json"
  );

  expect(await count("ws-a", "docId = 'doc-1'")).toBeGreaterThan(0);

  // Simulate an interrupted embed: chunks exist but their document_vectors rows do not.
  mockVectors.splice(
    0,
    mockVectors.length,
    ...mockVectors.filter((r) => r.docId !== "doc-1")
  );
  await provider.deleteDocumentFromNamespace("ws-a", "doc-1");

  expect(await count("ws-a", "docId = 'doc-1'")).toBe(0);
  expect(await count("ws-a", "docId = 'doc-2'")).toBeGreaterThan(0);
});

it("adds the chunk columns to tables created before they existed", async () => {
  const client = await lancedb.connect(path.resolve(STORAGE_DIR, "lancedb"));
  await client.createTable("ws-legacy", [
    {
      id: "old-1",
      vector: [0.1, 0.2, 0.3],
      text: "legacy chunk",
      title: "old.txt",
      url: "file://old.txt",
    },
  ]);

  const result = await provider.addDocumentToNamespace(
    "ws-legacy",
    doc("doc-3", "new chunk"),
    "custom-documents/three.json"
  );
  expect(result).toEqual({ vectorized: true, error: null });

  expect(await fieldNames("ws-legacy")).toEqual(
    expect.arrayContaining(["docId", "page", "chunkStart", "chunkEnd"])
  );
  const written = await count("ws-legacy", "docId = 'doc-3'");
  expect(written).toBeGreaterThan(0);
  expect(await count("ws-legacy", "docId IS NULL")).toBe(1); // the pre-existing chunk

  await provider.deleteDocumentFromNamespace("ws-legacy", "doc-3");
  expect(await count("ws-legacy")).toBe(1);
});

it("does not write anything once the attempt was aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await provider.addDocumentToNamespace(
    "ws-aborted",
    doc("doc-4", "never written"),
    "custom-documents/four.json",
    false,
    { signal: controller.signal }
  );
  expect(result.vectorized).toBe(false);
  expect(await provider.hasNamespace("ws-aborted")).toBe(false);
});

describe("search only returns chunks of the workspace's active documents", () => {
  const {
    activeDocIdsForNamespace,
  } = require("../../../../utils/helpers/chat/sources");
  const search = async (namespace) => {
    const { client } = await provider.connect();
    return provider.similarityResponse({
      client,
      namespace,
      queryVector: [0.1, 0.5, 0.25],
      similarityThreshold: 0,
      topN: 10,
    });
  };

  it("prefilters by docId when every chunk carries one", async () => {
    await provider.addDocumentToNamespace(
      "ws-search",
      doc("doc-a", "alpha text"),
      "a.json"
    );
    await provider.addDocumentToNamespace(
      "ws-search",
      doc("doc-b", "beta text"),
      "b.json"
    );
    activeDocIdsForNamespace.mockResolvedValueOnce(new Set(["doc-a"]));

    const { sourceDocuments } = await search("ws-search");
    expect(sourceDocuments.length).toBeGreaterThan(0);
    expect(sourceDocuments.every((s) => s.docId === "doc-a")).toBe(true);
  });

  it("returns nothing when the workspace has no active documents", async () => {
    activeDocIdsForNamespace.mockResolvedValueOnce(new Set());
    const result = await search("ws-search");
    expect(result.sourceDocuments).toEqual([]);
  });

  it("falls back to the document_vectors mapping for chunks written before docIds", async () => {
    const client = await lancedb.connect(path.resolve(STORAGE_DIR, "lancedb"));
    await client.createTable("ws-mixed", [
      {
        id: "legacy-live",
        vector: [0.1, 0.5, 0.25],
        text: "legacy live",
        title: "l.txt",
        url: "file://l",
      },
      {
        id: "legacy-gone",
        vector: [0.1, 0.5, 0.26],
        text: "legacy gone",
        title: "g.txt",
        url: "file://g",
      },
    ]);
    mockVectors.push(
      { docId: "doc-live", vectorId: "legacy-live" },
      { docId: "doc-gone", vectorId: "legacy-gone" }
    );
    await provider.addDocumentToNamespace(
      "ws-mixed",
      doc("doc-new", "new text"),
      "n.json"
    );
    activeDocIdsForNamespace.mockResolvedValueOnce(
      new Set(["doc-live", "doc-new"])
    );

    const texts = (await search("ws-mixed")).contextTexts;
    expect(texts).toContain("legacy live");
    expect(texts.some((t) => t.includes("new text"))).toBe(true);
    expect(texts).not.toContain("legacy gone");
  });
});

describe("chunk locations", () => {
  const { TextSplitter } = require("../../../../utils/TextSplitter");
  const {
    activeDocIdsForNamespace,
  } = require("../../../../utils/helpers/chat/sources");
  // Three pages joined like the collector does, long enough for several chunks.
  const pages = [1, 2, 3].map(
    (n) =>
      `Page ${n} marker PG-${n}. ` +
      "Handbook sentence for testing. ".repeat(20)
  );
  const pageContent = pages.join("\n\n");
  const pageOffsets = pages.map((_, i) => ({
    page: i + 1,
    start: pages.slice(0, i).reduce((sum, page) => sum + page.length + 2, 0),
  }));
  const pdf = (docId) => ({
    docId,
    pageContent,
    title: "handbook.pdf",
    url: "file:///app/collector/hotdir/1732-handbook.pdf",
  });
  async function rows(namespace) {
    const client = await lancedb.connect(path.resolve(STORAGE_DIR, "lancedb"), {
      readConsistencyInterval: 0,
    });
    return (await client.openTable(namespace)).query().toArray();
  }

  it("stores page and offsets on every chunk and returns them with citations", async () => {
    const result = await provider.addDocumentToNamespace(
      "ws-pages",
      pdf("doc-pdf"),
      "custom-documents/handbook.json",
      false,
      { pageOffsets }
    );
    expect(result).toEqual({ vectorized: true, error: null });

    const chunks = await rows("ws-pages");
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      // The stored text is header + body; offsets cover the body only.
      expect(
        chunk.text.endsWith(pageContent.slice(chunk.chunkStart, chunk.chunkEnd))
      ).toBe(true);
      expect(chunk.page).toBe(
        TextSplitter.pageAt(pageOffsets, chunk.chunkStart)
      );
    }
    expect(new Set(chunks.map((chunk) => chunk.page))).toEqual(
      new Set([1, 2, 3])
    );

    activeDocIdsForNamespace.mockResolvedValueOnce(new Set(["doc-pdf"]));
    const { sources } = await provider.performSimilaritySearch({
      namespace: "ws-pages",
      input: "marker",
      LLMConnector: { embedTextInput: async () => [0.1, 0.5, 0.25] },
      similarityThreshold: 0,
      topN: 10,
    });
    expect(sources.length).toBe(chunks.length);
    for (const source of sources) {
      expect(source).toMatchObject({
        docId: "doc-pdf",
        url: "file://1732-handbook.pdf",
      });
      expect(Number.isInteger(source.page)).toBe(true);
      expect(source.chunkEnd).toBeGreaterThan(source.chunkStart);
    }
  });

  it("creates a table from a document without pages and accepts paged chunks later", async () => {
    // Column types are inferred from the first rows: a TXT has no pages at all.
    await provider.addDocumentToNamespace(
      "ws-txt-first",
      doc("doc-txt", "plain text without pages"),
      "custom-documents/plain.json"
    );
    expect(await fieldNames("ws-txt-first")).toEqual(
      expect.arrayContaining(["docId", "page", "chunkStart", "chunkEnd"])
    );

    const result = await provider.addDocumentToNamespace(
      "ws-txt-first",
      pdf("doc-paged"),
      "custom-documents/paged.json",
      false,
      { pageOffsets }
    );
    expect(result).toEqual({ vectorized: true, error: null });
    expect(await count("ws-txt-first", "page IS NULL")).toBe(1);
    expect(
      await count("ws-txt-first", "docId = 'doc-paged' AND page IS NOT NULL")
    ).toBeGreaterThan(2);
  });

  it("never turns the page map or the original's path into chunk columns", async () => {
    // Callers that pass the whole document file (page map and original included).
    const result = await provider.addDocumentToNamespace(
      "ws-full-doc",
      {
        ...pdf("doc-full"),
        pageOffsets,
        originalPath: "originals/doc-full.pdf",
      },
      "custom-documents/full.json"
    );
    expect(result).toEqual({ vectorized: true, error: null });

    const fields = await fieldNames("ws-full-doc");
    expect(fields).not.toContain("pageOffsets");
    expect(fields).not.toContain("originalPath");
    expect(await count("ws-full-doc", "page = 3")).toBeGreaterThan(0);
  });
});
