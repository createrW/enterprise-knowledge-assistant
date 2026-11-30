/* eslint-env jest */
// 工作区文档的移除与替换（一致性策略）：使文档变为活动或非活动的
// 数据库变更与任务取消、清理调度在同一个事务中完成；
// 向量绝不会在请求中被同步
// 删除。

jest.mock("../../utils/prisma", () => {
  const mockDb = { jobs: [], docs: [], nextId: 1, nextDocId: 1 };
  const matchValue = (actual, expected) => {
    if (
      expected &&
      typeof expected === "object" &&
      !(expected instanceof Date)
    ) {
      if ("in" in expected) return expected.in.includes(actual);
    }
    return actual === expected;
  };
  const matches = (row, where = {}) =>
    Object.entries(where).every(([k, v]) =>
      k === "OR" ? v.some((alt) => matches(row, alt)) : matchValue(row[k], v)
    );
  const client = {
    __db: mockDb,
    document_index_jobs: {
      create: jest.fn(async ({ data }) => {
        const row = {
          id: mockDb.nextId++,
          status: "queued",
          priority: 0,
          attempts: 0,
          maxAttempts: 3,
          cancelRequested: false,
          replacesDocId: null,
          ...data,
        };
        mockDb.jobs.push(row);
        return { ...row };
      }),
      findUnique: jest.fn(async ({ where }) => {
        const row = mockDb.jobs.find((r) => r.id === where.id);
        return row ? { ...row } : null;
      }),
      updateMany: jest.fn(async ({ where, data }) => {
        const rows = mockDb.jobs.filter((r) => matches(r, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      }),
    },
    workspace_documents: {
      findFirst: jest.fn(async ({ where }) => {
        const row = mockDb.docs.find((r) => matches(r, where));
        return row ? { ...row } : null;
      }),
      findMany: jest.fn(async ({ where }) =>
        mockDb.docs.filter((r) => matches(r, where)).map((r) => ({ ...r }))
      ),
      create: jest.fn(async ({ data }) => {
        const row = {
          id: mockDb.nextDocId++,
          pinned: false,
          watched: false,
          ...data,
        };
        mockDb.docs.push(row);
        return { ...row };
      }),
      delete: jest.fn(async ({ where }) => {
        mockDb.docs = mockDb.docs.filter((r) => r.id !== where.id);
      }),
    },
  };
  client.$transaction = jest.fn(async (fn) => fn(client));
  client.$executeRawUnsafe = jest.fn(async () => 0);
  return client;
});
jest.mock("../../utils/helpers", () => ({ getVectorDbClass: jest.fn() }));
jest.mock("../../models/vectors", () => ({
  DocumentVectors: { delete: jest.fn(async () => true) },
}));
jest.mock("../../utils/files", () => ({ fileData: jest.fn() }));
jest.mock("../../models/eventLogs", () => ({
  EventLogs: { logEvent: jest.fn() },
}));
jest.mock("../../models/telemetry", () => ({
  Telemetry: { sendTelemetry: jest.fn() },
}));
jest.mock("../../endpoints/utils", () => ({ getModelTag: () => "test" }));
jest.mock("jsonwebtoken", () => ({}));
jest.mock("../../utils/DocumentIndexWorker", () => {
  const wake = jest.fn();
  return { DocumentIndexWorker: { instance: () => ({ wake }) }, __wake: wake };
});

const prisma = require("../../utils/prisma");
const { getVectorDbClass } = require("../../utils/helpers");
const { Document } = require("../../models/documents");
const { DocumentIndexJob } = require("../../models/documentIndexJob");
const worker = require("../../utils/DocumentIndexWorker");

const workspace = { id: 1, slug: "rd", name: "R&D" };

beforeEach(() => {
  jest.clearAllMocks();
  prisma.__db.jobs = [];
  prisma.__db.docs = [];
  prisma.__db.nextId = 1;
  prisma.__db.nextDocId = 1;
});

function activeDocument(docpath, docId, extra = {}) {
  prisma.__db.docs.push({
    id: prisma.__db.nextDocId++,
    workspaceId: 1,
    docpath,
    docId,
    pinned: false,
    ...extra,
  });
}

function job(fields) {
  const row = {
    id: prisma.__db.nextId++,
    workspaceId: 1,
    status: "queued",
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    cancelRequested: false,
    replacesDocId: null,
    ...fields,
  };
  prisma.__db.jobs.push(row);
  return row;
}

describe("embedding a document", () => {
  it("hands the page map to the vector database separately and keeps storage details out of metadata", async () => {
    const { fileData } = require("../../utils/files");
    const pageOffsets = [
      { page: 1, start: 0 },
      { page: 2, start: 10 },
    ];
    fileData.mockResolvedValueOnce({
      title: "handbook.pdf",
      url: "file://handbook.pdf",
      pageContent: "page one\n\npage two",
      pageOffsets,
      originalPath: "originals/abc.pdf",
    });
    const addDocumentToNamespace = jest.fn(async () => ({
      vectorized: true,
      error: null,
    }));
    getVectorDbClass.mockReturnValue({ addDocumentToNamespace });

    const { document } = await Document.embedDocument(
      workspace,
      "custom-documents/handbook.json",
      { docId: "doc-pages" }
    );

    const [namespace, documentData, docpath, skipCache, options] =
      addDocumentToNamespace.mock.calls[0];
    expect([namespace, docpath, skipCache]).toEqual([
      "rd",
      "custom-documents/handbook.json",
      false,
    ]);
    expect(options.pageOffsets).toEqual(pageOffsets);
    expect(documentData).toEqual({
      docId: "doc-pages",
      title: "handbook.pdf",
      url: "file://handbook.pdf",
      pageContent: "page one\n\npage two",
    });
    expect(JSON.parse(document.metadata)).toEqual({
      title: "handbook.pdf",
      url: "file://handbook.pdf",
    });
  });

  describe("error classification (R1)", () => {
    const { ErrorKind } = require("../../utils/DocumentIndexWorker/errorClassification");

    function stubFileData() {
      const { fileData } = require("../../utils/files");
      fileData.mockResolvedValueOnce({
        title: "doc.txt",
        url: "file://doc.txt",
        pageContent: "hello",
      });
    }

    it("tags a missing source file as missing_source and keeps it non-retryable", async () => {
      const { fileData } = require("../../utils/files");
      fileData.mockResolvedValueOnce(null);
      const result = await Document.embedDocument(workspace, "gone.json");
      expect(result).toMatchObject({
        error: "Failed to load file data",
        retryable: false,
        errorKind: ErrorKind.missingSource,
      });
    });

    it.each([
      [400, ErrorKind.embedderConfig],
      [401, ErrorKind.embedderConfig],
      [404, ErrorKind.embedderConfig],
    ])(
      "an embedder HTTP %i is classified as permanent (embedder_config), not retried",
      async (status, kind) => {
        stubFileData();
        getVectorDbClass.mockReturnValue({
          addDocumentToNamespace: jest.fn(async () => ({
            vectorized: false,
            error: "GenericOpenAI Failed to embed: invalid api key",
            errorStatus: status,
          })),
        });
        const result = await Document.embedDocument(workspace, "a.json");
        expect(result).toMatchObject({ document: null, retryable: false, errorKind: kind });
      }
    );

    it.each([429, 500, 503])(
      "an embedder HTTP %i stays retryable (embedder_rate_limited/embedder_server_error)",
      async (status) => {
        stubFileData();
        getVectorDbClass.mockReturnValue({
          addDocumentToNamespace: jest.fn(async () => ({
            vectorized: false,
            error: "GenericOpenAI Failed to embed: mock injected embeddings failure",
            errorStatus: status,
          })),
        });
        const result = await Document.embedDocument(workspace, "a.json");
        expect(result.retryable).toBe(true);
        expect([ErrorKind.embedderRateLimited, ErrorKind.embedderServerError]).toContain(
          result.errorKind
        );
      }
    );

    it("an embedder failure with no HTTP status (connection/DNS failure) is retryable as network", async () => {
      stubFileData();
      getVectorDbClass.mockReturnValue({
        addDocumentToNamespace: jest.fn(async () => ({
          vectorized: false,
          error: "GenericOpenAI Failed to embed: Connection error.",
          errorStatus: undefined,
        })),
      });
      const result = await Document.embedDocument(workspace, "a.json");
      expect(result).toMatchObject({ retryable: true, errorKind: ErrorKind.network });
    });

    it("a thrown vectorize error (not a returned {vectorized:false}) also classifies by its .status", async () => {
      stubFileData();
      const thrown = new Error("GenericOpenAI Failed to embed: bad request");
      thrown.status = 400;
      getVectorDbClass.mockReturnValue({
        addDocumentToNamespace: jest.fn(async () => {
          throw thrown;
        }),
      });
      const result = await Document.embedDocument(workspace, "a.json");
      expect(result).toMatchObject({ retryable: false, errorKind: ErrorKind.embedderConfig });
    });
  });
});

describe("removing a document from a workspace", () => {
  it("deletes the record and queues a purge in the same transaction, without touching vectors inline", async () => {
    activeDocument("custom-documents/spec.json", "doc-v1");

    await Document.removeDocuments(
      workspace,
      ["custom-documents/spec.json"],
      9
    );

    expect(prisma.__db.docs).toHaveLength(0);
    expect(prisma.__db.jobs).toEqual([
      expect.objectContaining({
        operation: "purge",
        targetDocId: "doc-v1",
        docpath: "custom-documents/spec.json",
        priority: 10,
        createdBy: 9,
        status: "queued",
      }),
    ]);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(getVectorDbClass).not.toHaveBeenCalled();
    expect(worker.__wake).toHaveBeenCalled();
  });

  it("cancels pending embeds of the path and replacements of the removed document", async () => {
    activeDocument("custom-documents/spec.json", "doc-v1");
    const queuedEmbed = job({
      operation: "embed",
      docpath: "custom-documents/spec.json",
    });
    const runningReplace = job({
      operation: "replace",
      docpath: "custom-documents/spec-v2.json",
      replacesDocId: "doc-v1",
      status: "processing",
    });
    const otherDoc = job({
      operation: "embed",
      docpath: "custom-documents/other.json",
    });

    await Document.removeDocuments(workspace, ["custom-documents/spec.json"]);

    const byId = (id) => prisma.__db.jobs.find((j) => j.id === id);
    expect(byId(queuedEmbed.id).status).toBe("cancelled");
    expect(byId(runningReplace.id).cancelRequested).toBe(true);
    expect(byId(otherDoc.id).status).toBe("queued");
  });

  it("does nothing for documents that are not in the workspace", async () => {
    await Document.removeDocuments(workspace, [
      "custom-documents/missing.json",
    ]);
    expect(prisma.__db.jobs).toHaveLength(0);
    expect(worker.__wake).not.toHaveBeenCalled();
  });
});

describe("swapping in a new version", () => {
  const newVersion = (docId = "doc-v2") => ({
    docId,
    docpath: "custom-documents/spec-v2.json",
    filename: "spec-v2.json",
    workspaceId: 1,
    metadata: "{}",
  });

  it("activates the new version, retires the old one and queues its purge atomically", async () => {
    activeDocument("custom-documents/spec.json", "doc-v1", { pinned: true });
    const replace = job({
      operation: "replace",
      docpath: "custom-documents/spec-v2.json",
      targetDocId: "doc-v2",
      replacesDocId: "doc-v1",
      status: "processing",
    });

    const created = await DocumentIndexJob.swapUnlessCancelled(
      replace,
      newVersion()
    );

    expect(created).toMatchObject({ docId: "doc-v2", pinned: true });
    expect(prisma.__db.docs.map((d) => d.docId)).toEqual(["doc-v2"]);
    expect(prisma.__db.jobs.find((j) => j.operation === "purge")).toMatchObject(
      {
        targetDocId: "doc-v1",
        docpath: "custom-documents/spec.json",
      }
    );
  });

  it("keeps the old version when the replacement was cancelled", async () => {
    activeDocument("custom-documents/spec.json", "doc-v1");
    const replace = job({
      operation: "replace",
      replacesDocId: "doc-v1",
      status: "processing",
      cancelRequested: true,
    });

    expect(
      await DocumentIndexJob.swapUnlessCancelled(replace, newVersion())
    ).toBeNull();
    expect(prisma.__db.docs.map((d) => d.docId)).toEqual(["doc-v1"]);
    expect(prisma.__db.jobs.some((j) => j.operation === "purge")).toBe(false);
  });

  it("does not resurrect a document that was removed while its new version was embedding", async () => {
    const replace = job({
      operation: "replace",
      replacesDocId: "doc-v1",
      status: "processing",
    });
    expect(
      await DocumentIndexJob.swapUnlessCancelled(replace, newVersion())
    ).toBeNull();
    expect(prisma.__db.docs).toHaveLength(0);
  });
});

describe("duplicates and cancellation (indexing-1, indexing-3)", () => {
  it("removing a path removes every record of it and queues a purge for each", async () => {
    activeDocument("custom-documents/dup.json", "dup-1");
    activeDocument("custom-documents/dup.json", "dup-2");
    activeDocument("custom-documents/other.json", "keep");

    await Document.removeDocuments(workspace, ["custom-documents/dup.json"]);

    expect(prisma.__db.docs.map((d) => d.docId)).toEqual(["keep"]);
    expect(
      prisma.__db.jobs
        .filter((j) => j.operation === "purge")
        .map((j) => j.targetDocId)
        .sort()
    ).toEqual(["dup-1", "dup-2"]);
  });

  it("an embed stopped by its job is reported as cancelled, not as a retryable failure", async () => {
    const { fileData } = require("../../utils/files");
    fileData.mockResolvedValueOnce({ title: "t", pageContent: "text" });
    const shouldStop = jest.fn(async () => true);
    const addDocumentToNamespace = jest.fn(
      async (_ns, _doc, _path, _skip, options) => {
        expect(options.shouldStop).toBe(shouldStop);
        return { vectorized: false, error: "stopped", cancelled: true };
      }
    );
    getVectorDbClass.mockReturnValue({ addDocumentToNamespace });

    const result = await Document.embedDocument(
      workspace,
      "custom-documents/x.json",
      {
        docId: "doc-x",
        shouldStop,
      }
    );
    expect(result).toEqual({
      document: null,
      error: null,
      retryable: false,
      cancelled: true,
    });
    expect(prisma.__db.docs).toHaveLength(0);
  });
});

// spec-debug：索引 worker 清理文档时 document_vectors.deleteMany 因 SQLite 锁冲突失败，
// removeVectors 却仍返回 true，向量记录成为孤儿，清理任务也不会重试。
describe("removing a document's vectors", () => {
  const { DocumentVectors } = require("../../models/vectors");
  const vectorDb = (deleted = true) => {
    const db = { deleteDocumentFromNamespace: jest.fn(async () => deleted) };
    getVectorDbClass.mockReturnValue(db);
    return db;
  };

  it("succeeds once both the vector store and the document_vectors rows are cleared", async () => {
    const db = vectorDb();
    expect(await Document.removeVectors(workspace, "doc-v1")).toBe(true);
    expect(db.deleteDocumentFromNamespace).toHaveBeenCalledWith(
      workspace.slug,
      "doc-v1"
    );
    expect(DocumentVectors.delete).toHaveBeenCalledWith({ docId: "doc-v1" });
  });

  it("reports failure when the document_vectors rows could not be deleted, so the purge job retries", async () => {
    vectorDb();
    DocumentVectors.delete.mockResolvedValueOnce(false);
    expect(await Document.removeVectors(workspace, "doc-v1")).toBe(false);
  });

  it("reports failure without touching the rows when the vector store refuses", async () => {
    vectorDb(false);
    expect(await Document.removeVectors(workspace, "doc-v1")).toBe(false);
    expect(DocumentVectors.delete).not.toHaveBeenCalled();
  });
});
