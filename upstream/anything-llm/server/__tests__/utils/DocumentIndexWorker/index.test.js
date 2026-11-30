/* eslint-env jest */
// DocumentIndexWorker 使用真实的任务 model（内存 prisma）和桩化的嵌入步骤，
// 覆盖成功、带退避的重试、尝试次数上限、
// 不可重试的失败、尝试超时、运行中取消和重启恢复。

jest.mock("../../../utils/prisma", () => {
  const mockDb = { jobs: [], docs: [], workspaces: [{ id: 7, slug: "rd" }], nextId: 1 };
  const matchValue = (actual, expected) => {
    if (
      expected &&
      typeof expected === "object" &&
      !(expected instanceof Date)
    ) {
      if ("in" in expected) return expected.in.includes(actual);
      if ("lte" in expected) return actual <= expected.lte;
      if ("gte" in expected) return actual >= expected.gte;
      if ("lt" in expected) return actual < expected.lt;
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
          interruptions: 0,
          nextRunAt: new Date(0),
          lastUpdatedAt: new Date(),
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
      deleteMany: jest.fn(async ({ where }) => {
        const before = mockDb.jobs.length;
        mockDb.jobs = mockDb.jobs.filter((r) => !matches(r, where));
        return { count: before - mockDb.jobs.length };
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
    // 真实的 Workspace.get() 会把任何查询异常都吞成 null；这里直接模拟
    // #loadWorkspace 实际调用的 Prisma 方法，让测试能在 Prisma 边界注入
    // "查询本身失败" 与 "行确实不存在" 这两种不同语义（R1）。
    workspaces: {
      findUnique: jest.fn(async ({ where }) => {
        const row = mockDb.workspaces.find((r) => r.id === where.id);
        return row ? { ...row } : null;
      }),
    },
  };
  client.$transaction = jest.fn(async (fn) => fn(client));
  client.$executeRawUnsafe = jest.fn(async () => 0);
  return client;
});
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
jest.mock("../../../models/eventLogs", () => ({
  EventLogs: { logEvent: jest.fn(async () => ({})) },
}));

const prisma = require("../../../utils/prisma");
const { Document } = require("../../../models/documents");
const { emitProgress } = require("../../../utils/EmbeddingWorkerManager");
const { DocumentIndexJob } = require("../../../models/documentIndexJob");
const { DocumentIndexWorker } = require("../../../utils/DocumentIndexWorker");
const {
  ErrorKind,
} = require("../../../utils/DocumentIndexWorker/errorClassification");

/** 使所有排队任务立即到期，无需等待即可驱动重试。 */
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

/** 默认桩：成功的嵌入，并通过 worker 的钩子记录该文档。 */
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
  prisma.__db.workspaces = [{ id: 7, slug: "rd" }];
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
  expect(await DocumentIndexJob.claimNext()).toBeNull(); // 退避结束前未到期

  job = await runNext(worker);
  expect(job).toMatchObject({ status: "queued", attempts: 2 });
  job = await runNext(worker);
  expect(job).toMatchObject({
    status: "succeeded",
    attempts: 3,
    lastError: null,
  });
  // 每次尝试都先删除上一次尝试可能写入的内容。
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

it("fails immediately on a permanent embedder error, without spending the retry budget (R1: index error classification)", async () => {
  Document.embedDocument.mockResolvedValue({
    document: null,
    error: "GenericOpenAI Failed to embed: invalid api key",
    retryable: false,
    errorKind: ErrorKind.embedderConfig,
  });
  await enqueue();
  const job = await runNext(worker);
  expect(job).toMatchObject({
    status: "failed",
    attempts: 1,
    errorKind: ErrorKind.embedderConfig,
  });
  expect(Document.embedDocument).toHaveBeenCalledTimes(1);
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
  // 最后一次尝试之前一次，彻底失败之后一次。
  expect(Document.removeVectors).toHaveBeenCalledTimes(2);
  expect(Document.removeVectors).toHaveBeenLastCalledWith(
    { id: 7, slug: "rd" },
    queued.targetDocId
  );
});

it("removes what an attempt wrote when its last try times out", async () => {
  Document.embedDocument.mockImplementationOnce(() => new Promise(() => {}));
  const queued = await enqueue();
  prisma.__db.jobs[0].attempts = 2; // 这次领取是最后一次尝试
  const job = await runNext(worker);
  expect(job).toMatchObject({
    status: "failed",
    attempts: 3,
    errorKind: ErrorKind.timeout,
  });
  // 尝试之前一次，彻底超时之后一次。
  expect(Document.removeVectors).toHaveBeenCalledTimes(2);
  expect(Document.removeVectors).toHaveBeenLastCalledWith(
    { id: 7, slug: "rd" },
    queued.targetDocId
  );
});

it("keeps processing the queue when a job throws unexpectedly", async () => {
  prisma.workspaces.findUnique.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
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
    errorKind: ErrorKind.unknown,
  });
});

it("recovers a job stuck in processing when even the fallback requeue fails", async () => {
  prisma.workspaces.findUnique.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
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

it("does not cancel the job when the workspace lookup itself fails transiently (R1)", async () => {
  // 注入点是 #loadWorkspace 实际调用的 Prisma 方法，而不是 mock 掉整个
  // Workspace 模型：真实的 Workspace.get() 会把这种异常吞成 null，和
  // "工作区真的不存在" 无法区分，会被 #attempt 误判为删除并调用
  // markCancelled——这正是 R1 要修的问题，不能只在依赖桩层面验证。
  prisma.workspaces.findUnique.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
  await enqueue();
  makeDue();
  const job = await DocumentIndexJob.claimNext();
  await expect(worker.runJob(job)).rejects.toThrow("SQLITE_BUSY");
  // 异常原样向上抛出，没有被当成"工作区不存在"而静默转成 cancelled；
  // 任务留在 processing，交给 runJob 的调用方（#loop，见上面两个用例）
  // 按可重试的瞬时失败处理，不会被永久取消。
  expect(prisma.__db.jobs.find((j) => j.id === job.id)).toMatchObject({
    status: "processing",
  });
});

it("cancels the job once the workspace genuinely no longer exists", async () => {
  await enqueue();
  prisma.__db.workspaces = []; // 真正的行不存在（例如工作区已删除），不是查询异常
  const job = await runNext(worker);
  expect(job).toMatchObject({
    status: "cancelled",
    lastError: "Workspace no longer exists.",
  });
  expect(Document.embedDocument).not.toHaveBeenCalled();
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
        attemptSignal = signal; // 永不 resolve：模拟卡住的嵌入调用
      })
  );
  await enqueue("slow.json");
  await enqueue("next.json");

  const slow = await runNext(worker);
  expect(slow).toMatchObject({ status: "queued", attempts: 1 });
  expect(slow.lastError).toMatch(/timed out/);
  expect(slow.nextRunAt.getTime()).toBeGreaterThan(Date.now());
  expect(attemptSignal.aborted).toBe(true);

  // 超时的任务等待其退避，队列中的其余任务不受阻塞。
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
      // 嵌入器忙碌期间，该文档被从工作区移除。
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
  await DocumentIndexJob.claimNext(); // 服务器停止时它正在运行
  expect(prisma.__db.jobs[0].status).toBe("processing");

  await worker.start();
  try {
    const deadline = Date.now() + 2_000;
    while (prisma.__db.jobs[0].status !== "succeeded" && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
  } finally {
    await worker.stop();
  }
  // 被打断的那次领取仍计入 attempts，另外记一次打断（U4）。
  expect(prisma.__db.jobs[0]).toMatchObject({
    status: "succeeded",
    attempts: 2,
    interruptions: 1,
  });
  expect(prisma.__db.docs).toHaveLength(1);
});

describe("cancellation and cleanup (indexing-3, indexing-13)", () => {
  const { purgeVectorCache } = require("../../../utils/files");
  const { EventLogs } = require("../../../models/eventLogs");
  const { enqueueEmbeds } = require("../../../utils/DocumentIndexWorker");

  it("hands the embed a stop check that follows the job's cancel flag", async () => {
    let observed = [];
    Document.embedDocument.mockImplementation(
      async (_workspace, _docpath, { shouldStop }) => {
        observed.push(await shouldStop());
        prisma.__db.jobs[0].cancelRequested = true;
        observed.push(await shouldStop());
        return {
          document: null,
          error: null,
          retryable: false,
          cancelled: true,
        };
      }
    );
    await enqueue();
    await runNext(worker);
    expect(observed).toEqual([false, true]);
  });

  it("a cancelled embed removes its vectors and the vector cache when nothing else uses the file", async () => {
    Document.embedDocument.mockResolvedValue({
      document: null,
      error: null,
      retryable: false,
      cancelled: true,
    });
    const queued = await enqueue("custom-documents/secret.json");
    const job = await runNext(worker);

    expect(job.status).toBe("cancelled");
    expect(Document.removeVectors).toHaveBeenLastCalledWith(
      { id: 7, slug: "rd" },
      queued.targetDocId
    );
    expect(purgeVectorCache).toHaveBeenCalledWith(
      "custom-documents/secret.json"
    );
  });

  it("keeps the vector cache while another workspace still uses the file", async () => {
    prisma.__db.docs.push({
      id: 50,
      workspaceId: 8,
      docpath: "custom-documents/shared.json",
      docId: "other",
    });
    Document.embedDocument.mockResolvedValue({
      document: null,
      error: null,
      retryable: false,
      cancelled: true,
    });
    await enqueue("custom-documents/shared.json");
    await runNext(worker);
    expect(purgeVectorCache).not.toHaveBeenCalled();
  });

  it("reports a purge that ran out of retries with an error event", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      Document.removeVectors.mockResolvedValue(false);
      await DocumentIndexJob.enqueuePurge({
        workspaceId: 7,
        docpath: "custom-documents/gone.json",
        targetDocId: "doc-gone",
      });
      let job;
      for (let attempt = 0; attempt < 5; attempt++) job = await runNext(worker);
      expect(job.status).toBe("failed");
      expect(EventLogs.logEvent).toHaveBeenCalledWith(
        "document_purge_failed",
        expect.objectContaining({
          docId: "doc-gone",
          workspaceSlug: "rd",
          docpath: "custom-documents/gone.json",
        })
      );
      expect(errorSpy.mock.calls.flat().join(" ")).toMatch(
        /failed permanently/
      );
    } finally {
      errorSpy.mockRestore();
      Document.removeVectors.mockResolvedValue(true);
    }
  });

  it("enqueueEmbeds reports paths that are already active documents instead of queueing them", async () => {
    prisma.__db.docs.push({
      id: 60,
      workspaceId: 7,
      docpath: "custom-documents/done.json",
      docId: "done",
    });
    const result = await enqueueEmbeds({ id: 7, slug: "rd" }, [
      "custom-documents/done.json",
      "custom-documents/new.json",
    ]);
    expect(result.alreadyIndexed).toEqual(["custom-documents/done.json"]);
    expect(result.jobs.map((job) => job.docpath)).toEqual([
      "custom-documents/new.json",
    ]);
    expect(emitProgress).toHaveBeenCalledWith(
      "rd",
      expect.objectContaining({
        filenames: ["custom-documents/new.json"],
        totalDocs: 1,
      })
    );
  });

  it("cleans up finished jobs on start and stops the cleanup timer on stop", async () => {
    prisma.__db.jobs.push({
      id: 500,
      status: "succeeded",
      lastUpdatedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
    });
    await worker.start();
    expect(worker.cleanupTimer).not.toBeNull();
    await worker.stop();
    expect(worker.cleanupTimer).toBeNull();
    expect(prisma.__db.jobs.find((job) => job.id === 500)).toBeUndefined();
  });
});

// U11（KTD15）：停止时等待进行中的尝试，有时限；到时仍未结束的任务保持 processing，
// 由下次启动的重新入队接手。认领检查返回 false 时不认领新任务（失去租约后不再开始新的写入）。
describe("stopping and the claim guard", () => {
  const waitFor = async (predicate, ms = 2_000) => {
    const deadline = Date.now() + ms;
    while (!predicate() && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    return predicate();
  };

  it("reports an attempt that outlives the stop timeout and leaves it for the next start", async () => {
    let finishAttempt;
    Document.embedDocument.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishAttempt = () =>
            resolve({ document: { docId: "x" }, error: null });
        })
    );
    const queued = await enqueue("slow.json");
    await worker.start();
    expect(await waitFor(() => !!finishAttempt)).toBe(true);

    const result = await worker.stop({ timeoutMs: 50 });
    expect(result).toEqual({ drained: false, jobId: queued.id });
    // 进程即将退出：任务保持 processing，下次启动时重新入队
    expect(prisma.__db.jobs[0].status).toBe("processing");
    const { requeued } = await DocumentIndexJob.requeueInterrupted();
    expect(requeued).toBe(1);
    expect(prisma.__db.jobs[0]).toMatchObject({
      status: "queued",
      interruptions: 1,
    });
    // 收尾：让被留下的尝试结束、循环退出，避免影响后面的用例
    finishAttempt();
    await worker.stop();
  });

  it("waits for a short attempt to finish within the stop timeout", async () => {
    let finishAttempt;
    Document.embedDocument.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishAttempt = () =>
            resolve({ document: { docId: "y" }, error: null });
        })
    );
    await enqueue("short.json");
    await worker.start();
    expect(await waitFor(() => !!finishAttempt)).toBe(true);
    setTimeout(() => finishAttempt(), 30);
    expect(await worker.stop({ timeoutMs: 2_000 })).toEqual({
      drained: true,
      jobId: null,
    });
    expect(prisma.__db.jobs[0].status).toBe("succeeded");
    expect(worker.currentJobId).toBeNull();
  });

  it("does not claim new jobs while the claim guard returns false", async () => {
    let allowed = false;
    worker.setClaimGuard(() => allowed);
    await enqueue("guarded.json");
    await worker.start();
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(prisma.__db.jobs[0].status).toBe("queued");
      expect(Document.embedDocument).not.toHaveBeenCalled();
      // 检查抛错同样按“不认领”处理
      worker.setClaimGuard(() => {
        throw new Error("lease state unavailable");
      });
      worker.wake();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(prisma.__db.jobs[0].status).toBe("queued");
      allowed = true;
      worker.setClaimGuard(() => allowed);
      worker.wake();
      expect(
        await waitFor(() => prisma.__db.jobs[0].status === "succeeded")
      ).toBe(true);
    } finally {
      await worker.stop();
    }
  });
});
