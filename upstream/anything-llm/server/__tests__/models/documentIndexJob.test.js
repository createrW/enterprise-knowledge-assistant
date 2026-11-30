/* eslint-env jest */
// 持久化索引任务队列的状态机，基于内存中的 prisma 替身，
// 该替身实现了 model 所依赖的条件更新。

jest.mock("../../utils/prisma", () => {
  const mockDb = { jobs: [], docs: [], nextId: 1 };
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
      if ("not" in expected) return actual !== expected.not;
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
  const sort = (rows, orderBy = []) => {
    const orders = Array.isArray(orderBy) ? orderBy : [orderBy];
    return [...rows].sort((a, b) => {
      for (const order of orders) {
        const [key, dir] = Object.entries(order)[0];
        if (a[key] < b[key]) return dir === "asc" ? -1 : 1;
        if (a[key] > b[key]) return dir === "asc" ? 1 : -1;
      }
      return 0;
    });
  };
  const client = {
    __db: mockDb,
    document_index_jobs: {
      create: jest.fn(async ({ data }) => {
        const row = {
          id: mockDb.nextId++,
          replacesDocId: null,
          status: "queued",
          priority: 0,
          attempts: 0,
          maxAttempts: 3,
          interruptions: 0,
          nextRunAt: new Date(),
          lastError: null,
          lockedAt: null,
          cancelRequested: false,
          createdBy: null,
          createdAt: new Date(),
          lastUpdatedAt: new Date(),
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
      findMany: jest.fn(async ({ where, orderBy, take } = {}) =>
        sort(
          mockDb.jobs.filter((r) => matches(r, where)),
          orderBy
        )
          .slice(0, take ?? undefined)
          .map((r) => ({ ...r }))
      ),
      count: jest.fn(
        async ({ where } = {}) =>
          mockDb.jobs.filter((r) => matches(r, where)).length
      ),
      updateMany: jest.fn(async ({ where, data }) => {
        const rows = mockDb.jobs.filter((r) => matches(r, where));
        rows.forEach((r) => apply(r, data));
        return { count: rows.length };
      }),
      update: jest.fn(async ({ where, data }) => {
        const row = mockDb.jobs.find((r) => r.id === where.id);
        apply(row, data);
        return { ...row };
      }),
      deleteMany: jest.fn(async ({ where }) => {
        const before = mockDb.jobs.length;
        mockDb.jobs = mockDb.jobs.filter((r) => !matches(r, where));
        return { count: before - mockDb.jobs.length };
      }),
    },
    workspace_documents: {
      findFirst: jest.fn(async ({ where }) => {
        const row = mockDb.docs.find((d) => matches(d, where));
        return row ? { ...row } : null;
      }),
      create: jest.fn(async ({ data }) => {
        const row = { id: mockDb.docs.length + 1, ...data };
        mockDb.docs.push(row);
        return row;
      }),
      findMany: jest.fn(async ({ where }) =>
        mockDb.docs.filter(
          (d) =>
            d.workspaceId === where.workspaceId &&
            where.docId.in.includes(d.docId)
        )
      ),
    },
  };
  client.$transaction = jest.fn(async (fn) => fn(client));
  client.$executeRawUnsafe = jest.fn(async () => 0);
  return client;
});

jest.mock("../../utils/files", () => ({
  fileData: jest.fn(async (docpath) =>
    docpath.includes("missing") ? null : { title: `title of ${docpath}` }
  ),
}));

const prisma = require("../../utils/prisma");
const { DocumentIndexJob } = require("../../models/documentIndexJob");

const WS = 7;
const T0 = new Date("2026-11-27T10:00:00Z");
const later = (ms) => new Date(T0.getTime() + ms);

beforeEach(() => {
  jest.clearAllMocks();
  prisma.__db.jobs = [];
  prisma.__db.docs = [];
  prisma.__db.nextId = 1;
  delete process.env.DOCUMENT_INDEX_RETRY_BASE_MS;
  delete process.env.DOCUMENT_INDEX_RETRY_MAX_MS;
});

async function queuedJob(docpath = "custom-documents/a.json", extra = {}) {
  const { job } = await DocumentIndexJob.enqueue({ workspaceId: WS, docpath });
  Object.assign(
    prisma.__db.jobs.find((j) => j.id === job.id),
    { nextRunAt: T0, ...extra }
  );
  return job;
}

describe("enqueue", () => {
  it("fixes the target document id when the job is created", async () => {
    const { job, created } = await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "custom-documents/a.json",
      createdBy: 2,
    });
    expect(created).toBe(true);
    expect(job).toMatchObject({
      operation: "embed",
      status: "queued",
      createdBy: 2,
    });
    expect(job.targetDocId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("returns the active job instead of creating a second one for the same document", async () => {
    const first = await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "x.json",
    });
    const second = await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "x.json",
    });
    expect(second.created).toBe(false);
    expect(second.job.id).toBe(first.job.id);
    expect(prisma.__db.jobs).toHaveLength(1);
  });

  it("allows a new embed once the previous one finished", async () => {
    const first = await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "x.json",
    });
    prisma.__db.jobs[0].status = "succeeded";
    const second = await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "x.json",
    });
    expect(second.created).toBe(true);
    expect(second.job.targetDocId).not.toBe(first.job.targetDocId);
  });

  it("queues purges alongside active embeds, with higher priority", async () => {
    await DocumentIndexJob.enqueue({ workspaceId: WS, docpath: "x.json" });
    const purge = await DocumentIndexJob.enqueuePurge({
      workspaceId: WS,
      docpath: "x.json",
      targetDocId: "old-doc",
    });
    expect(purge).toMatchObject({
      operation: "purge",
      priority: 10,
      targetDocId: "old-doc",
    });
    expect(prisma.__db.jobs).toHaveLength(2);
  });
});

describe("claimNext", () => {
  it("claims due jobs by priority, then age, and never hands a job out twice", async () => {
    const normal = await queuedJob("a.json");
    const purge = await DocumentIndexJob.enqueuePurge({
      workspaceId: WS,
      docpath: "b.json",
      targetDocId: "d",
    });
    prisma.__db.jobs.find((j) => j.id === purge.id).nextRunAt = T0;

    const first = await DocumentIndexJob.claimNext(later(0));
    expect(first).toMatchObject({
      id: purge.id,
      status: "processing",
      attempts: 1,
    });
    expect(first.lockedAt).toEqual(later(0));

    const second = await DocumentIndexJob.claimNext(later(0));
    expect(second.id).toBe(normal.id);
    expect(await DocumentIndexJob.claimNext(later(0))).toBeNull();
  });

  it("leaves jobs that are not due yet", async () => {
    await queuedJob("a.json", { nextRunAt: later(5_000) });
    expect(await DocumentIndexJob.claimNext(later(1_000))).toBeNull();
    expect(await DocumentIndexJob.claimNext(later(5_000))).not.toBeNull();
  });
});

describe("failures and retries", () => {
  it("retries with growing backoff and fails for good at maxAttempts", async () => {
    await queuedJob();
    let job = await DocumentIndexJob.claimNext(later(0));
    expect(
      await DocumentIndexJob.markAttemptFailed(job, "embedder down", {
        now: later(0),
      })
    ).toBe("queued");
    expect(prisma.__db.jobs[0]).toMatchObject({
      status: "queued",
      lastError: "embedder down",
    });
    expect(prisma.__db.jobs[0].nextRunAt).toEqual(later(10_000));

    job = await DocumentIndexJob.claimNext(later(10_000));
    expect(job.attempts).toBe(2);
    await DocumentIndexJob.markAttemptFailed(job, "embedder down", {
      now: later(10_000),
    });
    expect(prisma.__db.jobs[0].nextRunAt).toEqual(later(30_000));

    job = await DocumentIndexJob.claimNext(later(30_000));
    expect(job.attempts).toBe(3);
    expect(
      await DocumentIndexJob.markAttemptFailed(job, "still down", {
        now: later(30_000),
      })
    ).toBe("failed");
    expect(prisma.__db.jobs[0]).toMatchObject({
      status: "failed",
      lastError: "still down",
      attempts: 3,
    });
  });

  it("caps the backoff at 60 seconds", () => {
    expect(DocumentIndexJob.backoffMs(1)).toBe(10_000);
    expect(DocumentIndexJob.backoffMs(2)).toBe(20_000);
    expect(DocumentIndexJob.backoffMs(3)).toBe(40_000);
    expect(DocumentIndexJob.backoffMs(4)).toBe(60_000);
    expect(DocumentIndexJob.backoffMs(9)).toBe(60_000);
  });

  it("fails non-retryable errors immediately", async () => {
    await queuedJob();
    const job = await DocumentIndexJob.claimNext(later(0));
    expect(
      await DocumentIndexJob.markAttemptFailed(
        job,
        "Failed to load file data",
        { retryable: false }
      )
    ).toBe("failed");
    expect(prisma.__db.jobs[0].attempts).toBe(1);
  });

  it("only moves jobs that are processing", async () => {
    await queuedJob();
    const job = { ...prisma.__db.jobs[0] };
    expect(await DocumentIndexJob.markAttemptFailed(job, "x")).toBeNull();
    expect(await DocumentIndexJob.markSucceeded(job.id)).toBe(false);
    expect(prisma.__db.jobs[0].status).toBe("queued");
  });

  describe("error classification persistence (R1)", () => {
    it("persists errorKind on a retrying attempt and again on the final failure", async () => {
      await queuedJob();
      let job = await DocumentIndexJob.claimNext(later(0));
      await DocumentIndexJob.markAttemptFailed(job, "503 from embedder", {
        retryable: true,
        errorKind: "embedder_server_error",
        now: later(0),
      });
      expect(prisma.__db.jobs[0]).toMatchObject({
        status: "queued",
        errorKind: "embedder_server_error",
      });

      job = await DocumentIndexJob.claimNext(later(10_000));
      expect(job.attempts).toBe(2);
      await DocumentIndexJob.markAttemptFailed(job, "503 from embedder", {
        retryable: true,
        errorKind: "embedder_server_error",
        now: later(10_000),
      });

      job = await DocumentIndexJob.claimNext(later(30_000));
      expect(job.attempts).toBe(3);
      await DocumentIndexJob.markAttemptFailed(job, "503 from embedder", {
        retryable: true,
        errorKind: "embedder_server_error",
        now: later(30_000),
      });
      // 耗尽重试：status failed，但 errorKind 仍是可重试类别，attempts 等于 maxAttempts，
      // 与下面"首次即永久"的用例区分开。
      expect(prisma.__db.jobs[0]).toMatchObject({
        status: "failed",
        errorKind: "embedder_server_error",
        attempts: 3,
      });
    });

    it("a permanent error fails on the first attempt, distinguishable from an exhausted retry by attempts == 1", async () => {
      await queuedJob();
      const job = await DocumentIndexJob.claimNext(later(0));
      expect(
        await DocumentIndexJob.markAttemptFailed(job, "401 invalid api key", {
          retryable: false,
          errorKind: "embedder_config",
          now: later(0),
        })
      ).toBe("failed");
      expect(prisma.__db.jobs[0]).toMatchObject({
        status: "failed",
        errorKind: "embedder_config",
        attempts: 1,
      });
    });

    it("manual retry after a permanent error fails immediately again if the condition still holds (does not loop)", async () => {
      await queuedJob();
      let job = await DocumentIndexJob.claimNext(later(0));
      await DocumentIndexJob.markAttemptFailed(job, "401 invalid api key", {
        retryable: false,
        errorKind: "embedder_config",
        now: later(0),
      });
      const { job: retried } = await DocumentIndexJob.retry(
        prisma.__db.jobs[0].id,
        WS
      );
      expect(retried.attempts).toBe(0);

      // retry() 把 nextRunAt 写成真实的 new Date()，不是测试用的固定时钟 T0，
      // 这里 claimNext 也要用真实当前时间，否则查不到这条刚重置的任务。
      job = await DocumentIndexJob.claimNext();
      expect(job.attempts).toBe(1);
      expect(
        await DocumentIndexJob.markAttemptFailed(job, "401 invalid api key", {
          retryable: false,
          errorKind: "embedder_config",
        })
      ).toBe("failed");
      // 仍然在第一次尝试就失败：同样的永久错误不会因为 attempts 归零而被重试多次。
      expect(prisma.__db.jobs[0]).toMatchObject({
        status: "failed",
        attempts: 1,
        errorKind: "embedder_config",
      });
    });

    it("clears errorKind once a retried job eventually succeeds", async () => {
      await queuedJob();
      let job = await DocumentIndexJob.claimNext(later(0));
      await DocumentIndexJob.markAttemptFailed(job, "503 from embedder", {
        retryable: true,
        errorKind: "embedder_server_error",
        now: later(0),
      });
      expect(prisma.__db.jobs[0].errorKind).toBe("embedder_server_error");

      job = await DocumentIndexJob.claimNext(later(10_000));
      expect(await DocumentIndexJob.markSucceeded(job.id)).toBe(true);
      expect(prisma.__db.jobs[0]).toMatchObject({
        status: "succeeded",
        lastError: null,
        errorKind: null,
      });
    });
  });
});

describe("cancellation", () => {
  it("cancels queued embeds and flags running ones for the removed document only", async () => {
    await queuedJob("gone.json");
    await queuedJob("other.json");
    const running = await DocumentIndexJob.claimNext(later(0)); // gone.json
    await queuedJob("gone.json"); // 运行期间不可能存在：去重会返回正在运行的任务
    const purge = await DocumentIndexJob.enqueuePurge({
      workspaceId: WS,
      docpath: "gone.json",
      targetDocId: "d",
    });

    const result = await DocumentIndexJob.cancelActiveFor(WS, "gone.json");
    expect(result).toEqual({ cancelled: 0, flagged: 1 });
    expect(
      prisma.__db.jobs.find((j) => j.id === running.id).cancelRequested
    ).toBe(true);
    expect(prisma.__db.jobs.find((j) => j.id === purge.id).status).toBe(
      "queued"
    );
    expect(
      prisma.__db.jobs.find((j) => j.docpath === "other.json").status
    ).toBe("queued");
  });

  it("cancels a queued embed outright", async () => {
    await queuedJob("gone.json");
    expect(await DocumentIndexJob.cancelActiveFor(WS, "gone.json")).toEqual({
      cancelled: 1,
      flagged: 0,
    });
    expect(prisma.__db.jobs[0]).toMatchObject({
      status: "cancelled",
      lastError: "Document was removed.",
    });
  });

  it("records the document only while the job is running and not cancelled", async () => {
    await queuedJob();
    const job = await DocumentIndexJob.claimNext(later(0));
    const record = {
      docId: job.targetDocId,
      docpath: job.docpath,
      workspaceId: WS,
    };

    expect(
      await DocumentIndexJob.persistUnlessCancelled(job.id, record)
    ).toMatchObject(record);

    prisma.__db.docs = [];
    prisma.__db.jobs[0].cancelRequested = true;
    expect(
      await DocumentIndexJob.persistUnlessCancelled(job.id, record)
    ).toBeNull();
    expect(prisma.__db.docs).toHaveLength(0);
    expect(await DocumentIndexJob.markSucceeded(job.id)).toBe(false);
  });

  // spec-debug：删除工作区时任务行随工作区级联删除。正在进行的尝试据此停下，
  // 不能把“任务已不存在”当作“没有取消、继续写入”（否则会重建已删除工作区的向量命名空间）
  it("treats a running job that no longer exists as cancelled, e.g. deleted with its workspace", async () => {
    await queuedJob();
    const job = await DocumentIndexJob.claimNext(later(0));
    expect(await DocumentIndexJob.isCancelRequested(job.id)).toBe(false);

    prisma.__db.jobs = prisma.__db.jobs.filter((j) => j.id !== job.id);
    expect(await DocumentIndexJob.isCancelRequested(job.id)).toBe(true);
  });

  // spec-debug：清空工作区的向量库时，该工作区写入向量的任务都要停下，否则进行中的尝试会在清空之后
  // 重建命名空间、重新登记文档，排队中的任务也会把文档加回来。清理任务保留（还要改写已存引用为墓碑）。
  it("stops every vector-writing job of a workspace when its vectors are reset, keeping purges and other workspaces", async () => {
    await queuedJob("a.json");
    await queuedJob("b.json");
    const running = await DocumentIndexJob.claimNext(later(0)); // a.json
    const purge = await DocumentIndexJob.enqueuePurge({
      workspaceId: WS,
      docpath: "gone.json",
      targetDocId: "d",
    });
    const { job: elsewhere } = await DocumentIndexJob.enqueue({
      workspaceId: WS + 1,
      docpath: "a.json",
    });
    const find = (id) => prisma.__db.jobs.find((j) => j.id === id);

    expect(await DocumentIndexJob.cancelWritesForWorkspace(WS)).toEqual({
      cancelled: 1,
      flagged: 1,
    });
    expect(find(running.id).cancelRequested).toBe(true);
    expect(await DocumentIndexJob.isCancelRequested(running.id)).toBe(true);
    expect(prisma.__db.jobs.find((j) => j.docpath === "b.json")).toMatchObject({
      status: "cancelled",
      lastError: "Workspace vectors were reset.",
    });
    expect(find(purge.id).status).toBe("queued");
    expect(find(elsewhere.id)).toMatchObject({
      status: "queued",
      cancelRequested: false,
    });
  });
});

describe("restart recovery and manual retry", () => {
  it("requeues jobs interrupted by a restart and counts the interruption, not an attempt", async () => {
    await queuedJob();
    await DocumentIndexJob.claimNext(later(0));
    expect(await DocumentIndexJob.requeueInterrupted(later(1))).toEqual({
      requeued: 1,
      failed: 0,
    });
    expect(prisma.__db.jobs[0]).toMatchObject({
      status: "queued",
      attempts: 1,
      interruptions: 1,
      lockedAt: null,
    });
    expect(prisma.__db.jobs[0].nextRunAt).toEqual(later(1));
  });

  it("fails a job that keeps being interrupted instead of crash-looping (migrations-7)", async () => {
    await queuedJob();
    const outcomes = [];
    for (let restart = 1; restart <= 4; restart++) {
      prisma.__db.jobs[0].nextRunAt = T0;
      await DocumentIndexJob.claimNext(later(restart));
      outcomes.push(await DocumentIndexJob.requeueInterrupted(later(restart)));
    }
    expect(outcomes.map((o) => o.failed)).toEqual([0, 0, 0, 1]);
    expect(prisma.__db.jobs[0]).toMatchObject({
      status: "failed",
      interruptions: 4,
      lockedAt: null,
    });
    expect(prisma.__db.jobs[0].lastError).toMatch(/Interrupted 4 times/);
    // 打断不会被当成一次失败的尝试来补偿：attempts 只由领取递增。
    expect(prisma.__db.jobs[0].attempts).toBe(4);
  });

  it("lets an administrator retry a failed job from scratch", async () => {
    await queuedJob();
    const job = await DocumentIndexJob.claimNext(later(0));
    await DocumentIndexJob.markAttemptFailed(job, "boom", { retryable: false });

    const { job: retried, error } = await DocumentIndexJob.retry(job.id, WS);
    expect(error).toBeNull();
    expect(retried).toMatchObject({
      status: "queued",
      attempts: 0,
      cancelRequested: false,
    });
  });

  it("refuses to retry jobs that did not fail, or while the document is being indexed again", async () => {
    await queuedJob("a.json");
    expect((await DocumentIndexJob.retry(1, WS)).error).toBe(
      "Only failed jobs can be retried."
    );

    prisma.__db.jobs[0].status = "failed";
    await DocumentIndexJob.enqueue({ workspaceId: WS, docpath: "a.json" });
    expect((await DocumentIndexJob.retry(1, WS)).error).toBe(
      "This document is already being indexed."
    );
    expect((await DocumentIndexJob.retry(1, WS + 1)).error).toBe(
      "Job not found."
    );
  });

  it("treats a non-numeric or out-of-range job id as not found without querying", async () => {
    prisma.document_index_jobs.findFirst.mockClear();
    for (const id of ["abc", "1e20"])
      expect(await DocumentIndexJob.retry(id, WS)).toEqual({
        job: null,
        error: "Job not found.",
      });
    expect(prisma.document_index_jobs.findFirst).not.toHaveBeenCalled();
  });
});

describe("status listing", () => {
  it("hides error details unless asked for them", async () => {
    await queuedJob();
    const job = await DocumentIndexJob.claimNext(later(0));
    await DocumentIndexJob.markAttemptFailed(job, "secret upstream error", {
      retryable: false,
    });

    const [memberView] = await DocumentIndexJob.forWorkspace(WS);
    expect(memberView.hasError).toBe(true);
    expect(memberView).not.toHaveProperty("lastError");
    expect(memberView).not.toHaveProperty("lockedAt");

    const [adminView] = await DocumentIndexJob.forWorkspace(WS, {
      includeErrors: true,
    });
    expect(adminView.lastError).toBe("secret upstream error");
  });
});

describe("job labels for the document manager", () => {
  it("adds the document title and, for replacements, the path of the version being replaced", async () => {
    prisma.__db.docs.push({
      id: 1,
      workspaceId: WS,
      docId: "doc-v1",
      docpath: "spec-v1.json",
    });
    await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "spec-v2.json",
      operation: "replace",
      replacesDocId: "doc-v1",
    });
    await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "missing.json",
    });

    const [missing, replace] = await DocumentIndexJob.forWorkspace(WS);
    expect(replace).toMatchObject({
      operation: "replace",
      title: "title of spec-v2.json",
      replacesDocpath: "spec-v1.json",
    });
    expect(missing).toMatchObject({ title: null, replacesDocpath: null });
  });
});

describe("duplicate documents and races (indexing-1, migrations-6, identity-7)", () => {
  it("does not queue an embed for a path that is already an active document", async () => {
    prisma.__db.docs.push({
      id: 1,
      workspaceId: WS,
      docpath: "custom-documents/a.json",
      docId: "doc-a",
    });
    const result = await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "custom-documents/a.json",
    });
    expect(result).toEqual({ job: null, created: false, alreadyIndexed: true });
    expect(prisma.__db.jobs).toHaveLength(0);
  });

  it("returns the job created by a concurrent request when the unique index rejects the insert", async () => {
    // 另一个连接在本事务的检查之后插入了同一路径的活动任务。
    prisma.document_index_jobs.create.mockImplementationOnce(
      async ({ data }) => {
        prisma.__db.jobs.push({
          id: 99,
          ...data,
          status: "queued",
          operation: "embed",
        });
        throw Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
        });
      }
    );
    const { job, created } = await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "custom-documents/race.json",
    });
    expect(created).toBe(false);
    expect(job.id).toBe(99);
  });

  it("other insert errors still propagate", async () => {
    prisma.document_index_jobs.create.mockRejectedValueOnce(
      new Error("SQLITE_BUSY")
    );
    await expect(
      DocumentIndexJob.enqueue({ workspaceId: WS, docpath: "x.json" })
    ).rejects.toThrow("SQLITE_BUSY");
  });

  it("allows only one active replacement of the same previous version", async () => {
    const first = await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "custom-documents/v2.json",
      operation: "replace",
      replacesDocId: "doc-v1",
    });
    const second = await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "custom-documents/v2-again.json",
      operation: "replace",
      replacesDocId: "doc-v1",
    });
    expect(first.created).toBe(true);
    expect(second).toEqual({ job: first.job, created: false });
    expect(prisma.__db.jobs).toHaveLength(1);
  });

  it("cancels jobs for every docId of a removed path", async () => {
    await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "custom-documents/new-a.json",
      operation: "replace",
      replacesDocId: "dup-1",
    });
    await DocumentIndexJob.enqueue({
      workspaceId: WS,
      docpath: "custom-documents/new-b.json",
      operation: "replace",
      replacesDocId: "dup-2",
    });
    const result = await DocumentIndexJob.cancelActiveFor(
      WS,
      "custom-documents/a.json",
      prisma,
      ["dup-1", "dup-2"]
    );
    expect(result.cancelled).toBe(2);
  });
});

describe("terminal job retention (migrations-8)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = new Date("2026-11-27T12:00:00Z");
  const ago = (days) => new Date(NOW.getTime() - days * DAY);

  it("removes finished jobs past 30 days and failed jobs past 90 days only", async () => {
    for (const [status, days] of [
      ["succeeded", 31],
      ["succeeded", 29],
      ["cancelled", 31],
      ["failed", 89],
      ["failed", 91],
      ["queued", 400],
      ["processing", 400],
    ])
      prisma.__db.jobs.push({
        id: prisma.__db.nextId++,
        status,
        lastUpdatedAt: ago(days),
      });

    expect(await DocumentIndexJob.cleanupTerminal(NOW)).toBe(3);
    expect(
      prisma.__db.jobs.map((j) => [
        j.status,
        Math.round((NOW - j.lastUpdatedAt) / DAY),
      ])
    ).toEqual([
      ["succeeded", 29],
      ["failed", 89],
      ["queued", 400],
      ["processing", 400],
    ]);
  });

  it("honours the retention settings", async () => {
    process.env.DOCUMENT_INDEX_JOB_RETENTION_DAYS = "7";
    try {
      prisma.__db.jobs.push({
        id: prisma.__db.nextId++,
        status: "succeeded",
        lastUpdatedAt: ago(8),
      });
      expect(await DocumentIndexJob.cleanupTerminal(NOW)).toBe(1);
    } finally {
      delete process.env.DOCUMENT_INDEX_JOB_RETENTION_DAYS;
    }
  });
});
