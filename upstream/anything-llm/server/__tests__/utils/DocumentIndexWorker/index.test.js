/* eslint-env jest */
// DocumentIndexWorker with the real job model (in-memory prisma) and a stubbed
// embedding step, covering success, retry with backoff, the attempt cap,
// non-retryable failures, attempt timeouts, cancellation mid-run and restart recovery.

jest.mock("../../../utils/prisma", () => {
  const mockDb = { jobs: [], docs: [], nextId: 1 };
  const matchValue = (actual, expected) => {
    if (
      expected &&
      typeof expected === "object" &&
      !(expected instanceof Date)
    ) {
      if ("in" in expected) return expected.in.includes(actual);
      if ("lte" in expected) return actual <= expected.lte;
    }
    return actual === expected;
  };
  const matches = (row, where = {}) =>
    Object.entries(where).every(([k, v]) =>
      k === "OR" ? v.some((alt) => matches(row, alt)) : matchValue(row[k], v)
    );
  const apply = (row, data) => {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === "object" && "increment" in v) row[k] += v.increment;
      else if (v && typeof v === "object" && "decrement" in v)
        row[k] -= v.decrement;
      else row[k] = v;
    }
  };
  const sort = (rows, orderBy = []) =>
    [...rows].sort((a, b) => {
      for (const order of Array.isArray(orderBy) ? orderBy : [orderBy]) {
        const [key, dir] = Object.entries(order)[0];
        if (a[key] < b[key]) return dir === "asc" ? -1 : 1;
        if (a[key] > b[key]) return dir === "asc" ? 1 : -1;
      }
      return 0;
    });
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
          nextRunAt: new Date(0),
          lastError: null,
          lockedAt: null,
          cancelRequested: false,
          createdBy: null,
          ...data,
        };
        mockDb.jobs.push(row);
        return { ...row };
      }),
      findFirst: jest.fn(async ({ where, orderBy } = {}) => {
        const row = sort(
          mockDb.jobs.filter((r) => matches(r, where)),
          orderBy
        )[0];
        return row ? { ...row } : null;
      }),
      findUnique: jest.fn(async ({ where, select }) => {
        const row = mockDb.jobs.find((r) => r.id === where.id);
        if (!row) return null;
        return select
          ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]))
          : { ...row };
      }),
      count: jest.fn(
        async ({ where } = {}) =>
          mockDb.jobs.filter((r) => matches(r, where)).length
      ),
      updateMany: jest.fn(async ({ where, data }) => {
        const rows = mockDb.jobs.filter((r) => matches(r, where));
        rows.forEach((r) => apply(r, data));
        return { count: rows.length };
      }),
    },
    workspace_documents: {
      create: jest.fn(async ({ data }) => {
        mockDb.docs.push(data);
        return data;
      }),
      findFirst: jest.fn(async ({ where }) => {
        const row = mockDb.docs.find((r) => matches(r, where));
        return row ? { ...row } : null;
      }),
      delete: jest.fn(async ({ where }) => {
        mockDb.docs = mockDb.docs.filter((r) => r.id !== where.id);
      }),
      count: jest.fn(
        async ({ where } = {}) =>
          mockDb.docs.filter((r) => matches(r, where)).length
      ),
    },
  };
  client.$transaction = jest.fn(async (fn) => fn(client));
  client.$executeRawUnsafe = jest.fn(async () => 0);
  return client;
});
jest.mock("../../../models/workspace", () => ({
  Workspace: { get: jest.fn(async () => ({ id: 7, slug: "rd" })) },
}));
jest.mock("../../../models/documents", () => ({
  Document: {
    embedDocument: jest.fn(),
    removeVectors: jest.fn(async () => true),
  },
}));
jest.mock("../../../utils/EmbeddingWorkerManager", () => ({
  emitProgress: jest.fn(),
}));
jest.mock("../../../utils/helpers/chat/sources", () => ({
  tombstoneStoredSources: jest.fn(async () => 1),
}));
jest.mock("../../../utils/files", () => ({
  purgeVectorCache: jest.fn(async () => true),
}));

const prisma = require("../../../utils/prisma");
const { Document } = require("../../../models/documents");
const { emitProgress } = require("../../../utils/EmbeddingWorkerManager");
const { DocumentIndexJob } = require("../../../models/documentIndexJob");
const { DocumentIndexWorker } = require("../../../utils/DocumentIndexWorker");

/** Make every queued job due now, so retries can be driven without waiting. */
function makeDue() {
  for (const job of prisma.__db.jobs)
    if (job.status === "queued") job.nextRunAt = new Date(0);
}

async function runNext(worker) {
  makeDue();
  const job = await DocumentIndexJob.claimNext();
  if (!job) throw new Error("no job to run");
  await worker.runJob(job);
  return prisma.__db.jobs.find((j) => j.id === job.id);
}

/** Default stub: a successful embed that records the document via the worker's hook. */
function embedSucceeds() {
  Document.embedDocument.mockImplementation(
    async (workspace, docpath, { docId, persist }) => {
      const record = await persist({
        docId,
        docpath,
        workspaceId: workspace.id,
      });
      return record
        ? { document: record, error: null, retryable: false }
        : { document: null, error: null, retryable: false, cancelled: true };
    }
  );
}

let worker;
let logSpy;
beforeEach(() => {
  jest.clearAllMocks();
  prisma.__db.jobs = [];
  prisma.__db.docs = [];
  prisma.__db.nextId = 1;
  worker = new DocumentIndexWorker({
    pollIntervalMs: 10,
    attemptTimeoutMs: 200,
  });
  logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  embedSucceeds();
});
afterEach(() => logSpy.mockRestore());

const enqueue = (docpath = "custom-documents/a.json") =>
  DocumentIndexJob.enqueue({ workspaceId: 7, docpath, createdBy: 2 }).then(
    (r) => r.job
  );

it("cleans up earlier attempts, embeds under the job's docId and records the document", async () => {
  const queued = await enqueue();
  const job = await runNext(worker);

  expect(job).toMatchObject({ status: "succeeded", attempts: 1 });
  expect(Document.removeVectors).toHaveBeenCalledWith(
    { id: 7, slug: "rd" },
    queued.targetDocId
  );
  expect(Document.removeVectors.mock.invocationCallOrder[0]).toBeLessThan(
    Document.embedDocument.mock.invocationCallOrder[0]
  );
  expect(Document.embedDocument).toHaveBeenCalledWith(
    { id: 7, slug: "rd" },
    queued.docpath,
    expect.objectContaining({ docId: queued.targetDocId })
  );
  expect(prisma.__db.docs).toEqual([
    { docId: queued.targetDocId, docpath: queued.docpath, workspaceId: 7 },
  ]);
  const types = emitProgress.mock.calls.map(([, event]) => event.type);
  expect(types).toEqual(["doc_starting", "doc_complete", "all_complete"]);
});

it("retries retryable failures with backoff and succeeds on the third attempt (AE6)", async () => {
  Document.embedDocument
    .mockResolvedValueOnce({
      document: null,
      error: "502 from embedder",
      retryable: true,
    })
    .mockResolvedValueOnce({
      document: null,
      error: "502 from embedder",
      retryable: true,
    });
  await enqueue();

  let job = await runNext(worker);
  expect(job).toMatchObject({
    status: "queued",
    attempts: 1,
    lastError: "502 from embedder",
  });
  expect(job.nextRunAt.getTime()).toBeGreaterThan(Date.now());
  expect(await DocumentIndexJob.claimNext()).toBeNull(); // not due before the backoff

  job = await runNext(worker);
  expect(job).toMatchObject({ status: "queued", attempts: 2 });
  job = await runNext(worker);
  expect(job).toMatchObject({
    status: "succeeded",
    attempts: 3,
    lastError: null,
  });
  // Every attempt starts by removing what the previous one may have written.
  expect(Document.removeVectors).toHaveBeenCalledTimes(3);
});

it("fails the job and keeps the last error once maxAttempts is reached", async () => {
  Document.embedDocument.mockResolvedValue({
    document: null,
    error: "embedder down",
    retryable: true,
  });
  await enqueue();
  await runNext(worker);
  await runNext(worker);
  const job = await runNext(worker);
  expect(job).toMatchObject({
    status: "failed",
    attempts: 3,
    lastError: "embedder down",
  });
  expect(emitProgress.mock.calls.at(-2)[1]).toMatchObject({
    type: "doc_failed",
    error: "embedder down",
  });
});

it("removes what an embed wrote once it fails for good", async () => {
  Document.embedDocument.mockResolvedValue({
    document: null,
    error: "embedder down",
    retryable: true,
  });
  const queued = await enqueue();
  await runNext(worker);
  await runNext(worker);
  Document.removeVectors.mockClear();
  const job = await runNext(worker);
  expect(job.status).toBe("failed");
  // Once before the last attempt, once after it failed for good.
  expect(Document.removeVectors).toHaveBeenCalledTimes(2);
  expect(Document.removeVectors).toHaveBeenLastCalledWith(
    { id: 7, slug: "rd" },
    queued.targetDocId
  );
});

it("removes what an attempt wrote when its last try times out", async () => {
  Document.embedDocument.mockImplementationOnce(() => new Promise(() => {}));
  const queued = await enqueue();
  prisma.__db.jobs[0].attempts = 2; // this claim is the last attempt
  const job = await runNext(worker);
  expect(job).toMatchObject({ status: "failed", attempts: 3 });
  // Once before the attempt, once after it timed out for good.
  expect(Document.removeVectors).toHaveBeenCalledTimes(2);
  expect(Document.removeVectors).toHaveBeenLastCalledWith(
    { id: 7, slug: "rd" },
    queued.targetDocId
  );
});

it("keeps processing the queue when a job throws unexpectedly", async () => {
  const { Workspace } = require("../../../models/workspace");
  Workspace.get.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
  await enqueue("first.json");
  await enqueue("second.json");
  const byPath = (docpath) =>
    prisma.__db.jobs.find((j) => j.docpath === docpath);

  await worker.start();
  try {
    const deadline = Date.now() + 2_000;
    while (
      byPath("second.json").status !== "succeeded" &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    await worker.stop();
  }
  expect(byPath("second.json").status).toBe("succeeded");
  // 抛错的任务被兜底放回队列（带退避），不会卡在 processing。
  expect(byPath("first.json")).toMatchObject({
    status: "queued",
    lastError: "SQLITE_BUSY",
  });
});

it("recovers a job stuck in processing when even the fallback requeue fails", async () => {
  const { Workspace } = require("../../../models/workspace");
  Workspace.get.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
  const spy = jest
    .spyOn(DocumentIndexJob, "markAttemptFailed")
    .mockRejectedValueOnce(new Error("SQLITE_BUSY"));
  await enqueue("stuck.json");

  await worker.start();
  try {
    const deadline = Date.now() + 2_000;
    while (prisma.__db.jobs[0].status !== "succeeded" && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    await worker.stop();
    spy.mockRestore();
  }
  expect(prisma.__db.jobs[0].status).toBe("succeeded");
});

it("does not wipe an already recorded document when finishing the job failed once", async () => {
  const spy = jest
    .spyOn(DocumentIndexJob, "markSucceeded")
    .mockRejectedValueOnce(new Error("SQLITE_BUSY"));
  const queued = await enqueue();
  let job = await runNext(worker);
  spy.mockRestore();
  expect(job.status).toBe("queued");
  expect(prisma.__db.docs).toHaveLength(1);

  Document.removeVectors.mockClear();
  Document.embedDocument.mockClear();
  job = await runNext(worker);
  expect(job.status).toBe("succeeded");
  expect(Document.removeVectors).not.toHaveBeenCalled();
  expect(Document.embedDocument).not.toHaveBeenCalled();
  expect(prisma.__db.docs.map((d) => d.docId)).toEqual([queued.targetDocId]);
});

it("does not retry a missing source document", async () => {
  Document.embedDocument.mockResolvedValue({
    document: null,
    error: "Failed to load file data",
    retryable: false,
  });
  await enqueue();
  const job = await runNext(worker);
  expect(job).toMatchObject({ status: "failed", attempts: 1 });
});

it("abandons an attempt that exceeds the timeout, treats it as retryable and moves on", async () => {
  let attemptSignal = null;
  Document.embedDocument.mockImplementationOnce(
    (workspace, docpath, { signal }) =>
      new Promise(() => {
        attemptSignal = signal; // never resolves: a hung embedder call
      })
  );
  await enqueue("slow.json");
  await enqueue("next.json");

  const slow = await runNext(worker);
  expect(slow).toMatchObject({ status: "queued", attempts: 1 });
  expect(slow.lastError).toMatch(/timed out/);
  expect(slow.nextRunAt.getTime()).toBeGreaterThan(Date.now());
  expect(attemptSignal.aborted).toBe(true);

  // The timed-out job waits for its backoff; the rest of the queue is not blocked.
  const nextJob = await DocumentIndexJob.claimNext();
  expect(nextJob.docpath).toBe("next.json");
  await worker.runJob(nextJob);
  expect(prisma.__db.jobs.find((j) => j.id === nextJob.id).status).toBe(
    "succeeded"
  );
});

it("gives up on a document removed while it was being embedded", async () => {
  Document.embedDocument.mockImplementationOnce(
    async (workspace, docpath, { docId, persist }) => {
      // The document is removed from the workspace while the embedder is busy.
      await DocumentIndexJob.cancelActiveFor(workspace.id, docpath);
      const record = await persist({
        docId,
        docpath,
        workspaceId: workspace.id,
      });
      return record
        ? { document: record, error: null, retryable: false }
        : { document: null, error: null, retryable: false, cancelled: true };
    }
  );
  await enqueue();
  const job = await runNext(worker);

  expect(job.status).toBe("cancelled");
  expect(prisma.__db.docs).toHaveLength(0);
  expect(emitProgress.mock.calls.map(([, e]) => e.type)).toContain(
    "file_removed"
  );
});

describe("purge", () => {
  const {
    tombstoneStoredSources,
  } = require("../../../utils/helpers/chat/sources");
  const { purgeVectorCache } = require("../../../utils/files");
  const purge = () =>
    DocumentIndexJob.enqueuePurge({
      workspaceId: 7,
      docpath: "old.json",
      targetDocId: "old-doc",
    });

  it("removes the vectors, rewrites stored citations and drops the unused vector cache", async () => {
    await purge();
    const job = await runNext(worker);
    expect(job.status).toBe("succeeded");
    expect(Document.removeVectors).toHaveBeenCalledWith(
      { id: 7, slug: "rd" },
      "old-doc"
    );
    expect(tombstoneStoredSources).toHaveBeenCalledWith(7, "old-doc");
    expect(purgeVectorCache).toHaveBeenCalledWith("old.json");
    expect(Document.embedDocument).not.toHaveBeenCalled();
  });

  it("keeps the vector cache while another workspace still uses the file", async () => {
    prisma.__db.docs.push({
      id: 1,
      workspaceId: 8,
      docpath: "old.json",
      docId: "other",
    });
    await purge();
    expect((await runNext(worker)).status).toBe("succeeded");
    expect(purgeVectorCache).not.toHaveBeenCalled();
  });

  it("retries with backoff when the vector database refuses the delete", async () => {
    Document.removeVectors.mockResolvedValueOnce(false);
    await purge();
    let job = await runNext(worker);
    expect(job).toMatchObject({
      status: "queued",
      lastError: "Vector removal failed.",
    });
    job = await runNext(worker);
    expect(job.status).toBe("succeeded");
    expect(tombstoneStoredSources).toHaveBeenCalledTimes(1);
  });
});

describe("replace", () => {
  function replaceJob() {
    prisma.__db.docs.push({
      id: 1,
      workspaceId: 7,
      docpath: "spec-v1.json",
      docId: "doc-v1",
      pinned: false,
    });
    return DocumentIndexJob.enqueue({
      workspaceId: 7,
      docpath: "spec-v2.json",
      operation: "replace",
      replacesDocId: "doc-v1",
    }).then((r) => r.job);
  }

  it("swaps in the new version once it is embedded and queues the old one for purging (AE2)", async () => {
    const queued = await replaceJob();
    const job = await runNext(worker);

    expect(job.status).toBe("succeeded");
    expect(prisma.__db.docs.map((d) => d.docId)).toEqual([queued.targetDocId]);
    expect(prisma.__db.jobs.find((j) => j.operation === "purge")).toMatchObject(
      {
        targetDocId: "doc-v1",
        docpath: "spec-v1.json",
        priority: 10,
      }
    );
  });

  it("keeps the old version serving when the new version fails to embed", async () => {
    Document.embedDocument.mockResolvedValue({
      document: null,
      error: "embedder down",
      retryable: true,
    });
    await replaceJob();
    await runNext(worker);
    await runNext(worker);
    const job = await runNext(worker);

    expect(job).toMatchObject({ status: "failed", lastError: "embedder down" });
    expect(prisma.__db.docs.map((d) => d.docId)).toEqual(["doc-v1"]);
    expect(prisma.__db.jobs.some((j) => j.operation === "purge")).toBe(false);
  });

  it("finishes a retry after the swap already committed without re-embedding", async () => {
    const spy = jest
      .spyOn(DocumentIndexJob, "markSucceeded")
      .mockRejectedValueOnce(new Error("SQLITE_BUSY"));
    const queued = await replaceJob();
    let job = await runNext(worker);
    spy.mockRestore();
    expect(job.status).toBe("queued");
    expect(prisma.__db.docs.map((d) => d.docId)).toEqual([queued.targetDocId]);

    Document.removeVectors.mockClear();
    Document.embedDocument.mockClear();
    await runNext(worker); // 高优先级的 purge 先执行
    job = await runNext(worker);
    expect(job).toMatchObject({ operation: "replace", status: "succeeded" });
    expect(Document.removeVectors).not.toHaveBeenCalledWith(
      expect.anything(),
      queued.targetDocId
    );
    expect(Document.embedDocument).not.toHaveBeenCalled();
    expect(
      prisma.__db.jobs.filter((j) => j.operation === "purge")
    ).toHaveLength(1);
  });
});

it("requeues interrupted jobs on start and finishes them", async () => {
  await enqueue();
  await DocumentIndexJob.claimNext(); // was running when the server stopped
  expect(prisma.__db.jobs[0].status).toBe("processing");

  await worker.start();
  try {
    const deadline = Date.now() + 2_000;
    while (prisma.__db.jobs[0].status !== "succeeded" && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    await worker.stop();
  }
  expect(prisma.__db.jobs[0]).toMatchObject({
    status: "succeeded",
    attempts: 1,
  });
  expect(prisma.__db.docs).toHaveLength(1);
});
