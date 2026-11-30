const { v4: uuidv4 } = require("uuid");
const prisma = require("../utils/prisma");
const { writeTransaction } = require("../utils/prisma/writeTransaction");

/** docpath 到已解析文档标题的映射（已解析的文件不可变）。 */
const titleCache = new Map();

function positiveIntFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Prisma 唯一约束冲突（含迁移中维护的部分唯一索引）。 */
function isUniqueViolation(error) {
  return error?.code === "P2002";
}

/**
 * 持久化的文档索引工作队列，由进程内唯一的
 * DocumentIndexWorker 执行。每次状态变更都是条件更新，因此任务只能
 * 沿状态机前进：
 *
 *   queued -> processing -> succeeded | failed | cancelled
 *              processing -> queued（可重试的失败，或重启后的恢复）
 *   failed -> queued（管理员手动重试）
 */
const DocumentIndexJob = {
  operations: Object.freeze({
    embed: "embed",
    replace: "replace",
    purge: "purge",
  }),
  statuses: Object.freeze({
    queued: "queued",
    processing: "processing",
    succeeded: "succeeded",
    failed: "failed",
    cancelled: "cancelled",
  }),
  activeStatuses: ["queued", "processing"],
  // 清理任务让已移除的文档在物理上消失；它们先于新任务运行。
  priorities: Object.freeze({ normal: 0, purge: 10 }),

  /** 第 `attempt` 次重试前的延迟（从 1 起算）：10s、20s、40s，之后封顶 60s。 */
  backoffMs: function (attempt = 1) {
    const base = positiveIntFromEnv("DOCUMENT_INDEX_RETRY_BASE_MS", 10_000);
    const max = positiveIntFromEnv("DOCUMENT_INDEX_RETRY_MAX_MS", 60_000);
    return Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  },

  /** 被重启打断多少次之后放弃（每次打断都可能是任务本身让进程崩溃）。 */
  maxInterruptions: function () {
    return positiveIntFromEnv("DOCUMENT_INDEX_MAX_INTERRUPTIONS", 3);
  },

  _activeJobFor: function (client, { workspaceId, docpath, replacesDocId }) {
    return client.document_index_jobs.findFirst({
      where: {
        workspaceId: Number(workspaceId),
        operation: { in: [this.operations.embed, this.operations.replace] },
        status: { in: this.activeStatuses },
        OR: [
          { docpath: String(docpath) },
          ...(replacesDocId
            ? [
                {
                  operation: this.operations.replace,
                  replacesDocId: String(replacesDocId),
                },
              ]
            : []),
        ],
      },
    });
  },

  /**
   * 把一个文档嵌入（或替换）到工作区的任务入队。每个工作区文档路径、
   * 每个被替换的旧版本，同一时间都只能有一个活动任务：已存在时直接返回它
   * （数据库的部分唯一索引兜底并发请求）。
   * 该路径已经是工作区的活动文档时，embed 不再入队（重复添加会产生重复文档）。
   * 任务将写入的文档 id 在此刻就固定下来，因此重试和重启
   * 总是清理并重写同一个文档。
   * @param {{workspaceId: number, docpath: string, operation?: "embed"|"replace", replacesDocId?: string|null, createdBy?: number|null, maxAttempts?: number}} params
   * @returns {Promise<{job: object|null, created: boolean, alreadyIndexed?: boolean}>}
   */
  enqueue: async function ({
    workspaceId,
    docpath,
    operation = "embed",
    replacesDocId = null,
    createdBy = null,
    maxAttempts = 3,
  }) {
    if (![this.operations.embed, this.operations.replace].includes(operation))
      throw new Error(`Cannot enqueue operation ${operation} with enqueue().`);
    const key = { workspaceId, docpath, replacesDocId };
    try {
      return await this._enqueueOnce(key, {
        operation,
        createdBy,
        maxAttempts,
      });
    } catch (error) {
      // 并发入队撞上部分唯一索引：另一个请求刚建好任务，返回它。
      if (!isUniqueViolation(error)) throw error;
      const existing = await this._activeJobFor(prisma, key);
      if (!existing) throw error;
      return { job: existing, created: false };
    }
  },

  _enqueueOnce: async function (
    { workspaceId, docpath, replacesDocId },
    { operation, createdBy, maxAttempts }
  ) {
    return writeTransaction(async (tx) => {
      const existing = await this._activeJobFor(tx, {
        workspaceId,
        docpath,
        replacesDocId,
      });
      if (existing) return { job: existing, created: false };

      if (operation === this.operations.embed) {
        const indexed = await tx.workspace_documents.findFirst({
          where: { workspaceId: Number(workspaceId), docpath: String(docpath) },
          select: { id: true },
        });
        if (indexed) return { job: null, created: false, alreadyIndexed: true };
      }

      const job = await tx.document_index_jobs.create({
        data: {
          workspaceId: Number(workspaceId),
          docpath: String(docpath),
          operation,
          targetDocId: uuidv4(),
          replacesDocId,
          createdBy: createdBy ? Number(createdBy) : null,
          maxAttempts,
        },
      });
      return { job, created: true };
    });
  },

  /**
   * 把物理删除某工作区文档向量的任务入队。
   * @param {{workspaceId: number, docpath: string, targetDocId: string, createdBy?: number|null}} params
   * @param {object} [tx] - prisma 事务客户端
   */
  enqueuePurge: async function (
    { workspaceId, docpath, targetDocId, createdBy = null },
    tx = prisma
  ) {
    return tx.document_index_jobs.create({
      data: {
        workspaceId: Number(workspaceId),
        docpath: String(docpath),
        operation: this.operations.purge,
        targetDocId: String(targetDocId),
        priority: this.priorities.purge,
        maxAttempts: 5,
        createdBy: createdBy ? Number(createdBy) : null,
      },
    });
  },

  /**
   * 取下一个可运行的任务：优先级最高，其次是到期最早的。状态
   * 变更是条件更新，因此同一任务不会被分发两次。
   * @param {Date} [now]
   * @returns {Promise<object|null>} 该任务，此时为 `processing` 且 `attempts` 已加一
   */
  /**
   * 指标用（KTD6）：各状态的任务数，以及最早一个可执行（nextRunAt 已到）的排队任务
   * 开始等待的时间。处于重试退避中的任务不算积压。
   * @returns {Promise<{byStatus: Record<string, number>, oldestQueuedAt: Date|null}>}
   */
  queueStats: async function (now = new Date()) {
    const groups = await prisma.document_index_jobs.groupBy({
      by: ["status"],
      _count: { _all: true },
    });
    const byStatus = Object.fromEntries(
      Object.values(this.statuses).map((status) => [status, 0])
    );
    for (const group of groups) byStatus[group.status] = group._count._all;
    const oldest = await prisma.document_index_jobs.findFirst({
      where: { status: this.statuses.queued, nextRunAt: { lte: now } },
      orderBy: { nextRunAt: "asc" },
      select: { nextRunAt: true },
    });
    return { byStatus, oldestQueuedAt: oldest?.nextRunAt ?? null };
  },

  claimNext: async function (now = new Date()) {
    const candidate = await prisma.document_index_jobs.findFirst({
      where: { status: this.statuses.queued, nextRunAt: { lte: now } },
      orderBy: [{ priority: "desc" }, { nextRunAt: "asc" }, { id: "asc" }],
    });
    if (!candidate) return null;

    const { count } = await prisma.document_index_jobs.updateMany({
      where: { id: candidate.id, status: this.statuses.queued },
      data: {
        status: this.statuses.processing,
        lockedAt: now,
        attempts: { increment: 1 },
        lastUpdatedAt: now,
      },
    });
    if (count === 0) return null;
    return prisma.document_index_jobs.findUnique({
      where: { id: candidate.id },
    });
  },

  /**
   * @returns {Promise<boolean>} 任务不再运行，或其
   *   文档在此期间被移除时为 false（调用方随后将其记为已取消）
   */
  markSucceeded: async function (id, now = new Date()) {
    const { count } = await prisma.document_index_jobs.updateMany({
      where: { id, status: this.statuses.processing, cancelRequested: false },
      data: {
        status: this.statuses.succeeded,
        lockedAt: null,
        lastError: null,
        errorKind: null,
        lastUpdatedAt: now,
      },
    });
    return count === 1;
  },

  /**
   * 记录一次失败的尝试。可重试的失败带退避回到队列，
   * 直到达到 `maxAttempts`；其余情况直接让任务失败。瞬时错误（网络、429、
   * 5xx）与永久错误（嵌入服务 4xx 配置错误、源文件缺失）由调用方按
   * errorClassification.js 的结果传入 `retryable`，不再是一律可重试
   * 的硬编码；`errorKind` 一并持久化，使 `failed` 状态能区分"确属永久"
   * 还是"重试耗尽"：前者是 `errorKind` 属于 `errorClassification.js` 的
   * `PERMANENT_KINDS`（首次失败即终态，不要求 attempts 等于某个固定值——
   * 同一个任务可能先经历若干次瞬时失败、才遇到一次永久错误）；后者是
   * `retryable` 为真的分类下 `attempts` 达到 `maxAttempts` 而终止。
   * @param {{id: number, attempts: number, maxAttempts: number}} job
   * @param {string} error
   * @param {{retryable?: boolean, errorKind?: string|null, now?: Date}} [options]
   * @returns {Promise<"queued"|"failed"|null>} 新状态；任务不在 processing 时为 null
   */
  markAttemptFailed: async function (
    job,
    error,
    { retryable = true, errorKind = null, now = new Date() } = {}
  ) {
    const retry = retryable && job.attempts < job.maxAttempts;
    const { count } = await prisma.document_index_jobs.updateMany({
      where: { id: job.id, status: this.statuses.processing },
      data: retry
        ? {
            status: this.statuses.queued,
            nextRunAt: new Date(now.getTime() + this.backoffMs(job.attempts)),
            lockedAt: null,
            lastError: String(error || "Unknown error").slice(0, 2000),
            errorKind,
            lastUpdatedAt: now,
          }
        : {
            status: this.statuses.failed,
            lockedAt: null,
            lastError: String(error || "Unknown error").slice(0, 2000),
            errorKind,
            lastUpdatedAt: now,
          },
    });
    if (count !== 1) return null;
    return retry ? this.statuses.queued : this.statuses.failed;
  },

  markCancelled: async function (id, reason = "Document was removed.") {
    const { count } = await prisma.document_index_jobs.updateMany({
      where: { id, status: { in: this.activeStatuses } },
      data: {
        status: this.statuses.cancelled,
        lockedAt: null,
        lastError: reason,
        lastUpdatedAt: new Date(),
      },
    });
    return count === 1;
  },

  /**
   * 活动的 embed/replace 任务所对应的文档已被移除：取消排队中的任务，
   * 并标记运行中的任务，让 worker 在记录文档之前放弃。
   * 须在删除工作区文档的事务内调用。
   * @param {number} workspaceId
   * @param {string} docpath
   * @param {object} [tx] - prisma 事务客户端
   * @param {string|string[]|null} [docId] - 被移除文档的 docId（可以是多个）
   * @returns {Promise<{cancelled: number, flagged: number}>}
   */
  cancelActiveFor: async function (
    workspaceId,
    docpath,
    tx = prisma,
    docId = null
  ) {
    const docIds = [docId].flat().filter(Boolean);
    // 写入该文档路径的任务，以及对被移除文档的替换任务。
    const where = {
      workspaceId: Number(workspaceId),
      operation: { in: [this.operations.embed, this.operations.replace] },
      OR: [
        { docpath: String(docpath) },
        ...docIds.map((id) => ({ replacesDocId: String(id) })),
      ],
    };
    const now = new Date();
    const cancelled = await tx.document_index_jobs.updateMany({
      where: { ...where, status: this.statuses.queued },
      data: {
        status: this.statuses.cancelled,
        lastError: "Document was removed.",
        lastUpdatedAt: now,
      },
    });
    const flagged = await tx.document_index_jobs.updateMany({
      where: { ...where, status: this.statuses.processing },
      data: { cancelRequested: true, lastUpdatedAt: now },
    });
    return { cancelled: cancelled.count, flagged: flagged.count };
  },

  /**
   * 清空工作区的向量库时，停止该工作区全部写入向量的任务：排队中的 embed、replace 直接取消，
   * 运行中的置取消标记（尝试在下一个检查点停下，不再写入向量、不再登记文档）。
   * purge 任务保留：它们还要把已存聊天引用改写为墓碑。
   * 先取消排队中的再标记运行中的：两条更新之间被认领的任务已是 processing，由第二条标记。
   * @param {number} workspaceId
   * @returns {Promise<{cancelled: number, flagged: number}>}
   */
  cancelWritesForWorkspace: async function (workspaceId) {
    const where = {
      workspaceId: Number(workspaceId),
      operation: { in: [this.operations.embed, this.operations.replace] },
    };
    const now = new Date();
    const cancelled = await prisma.document_index_jobs.updateMany({
      where: { ...where, status: this.statuses.queued },
      data: {
        status: this.statuses.cancelled,
        lastError: "Workspace vectors were reset.",
        lastUpdatedAt: now,
      },
    });
    const flagged = await prisma.document_index_jobs.updateMany({
      where: { ...where, status: this.statuses.processing },
      data: { cancelRequested: true, lastUpdatedAt: now },
    });
    return { cancelled: cancelled.count, flagged: flagged.count };
  },

  /**
   * 取消仍在队列中等待的嵌入任务（尚未开始）。
   * @returns {Promise<{cancelled: number}>}
   */
  cancelQueued: async function (workspaceId, docpath) {
    const { count } = await prisma.document_index_jobs.updateMany({
      where: {
        workspaceId: Number(workspaceId),
        docpath: String(docpath),
        operation: this.operations.embed,
        status: this.statuses.queued,
      },
      data: {
        status: this.statuses.cancelled,
        lastError: "Removed from the queue.",
        lastUpdatedAt: new Date(),
      },
    });
    return { cancelled: count };
  },

  /**
   * 嵌入完成后记录该文档，除非任务期间已被取消。
   * 与取消检查在同一个事务中运行，因此不会
   * 与 `removeDocuments` 交错。
   * @param {number} jobId
   * @param {object} documentRecord - workspace_documents 的创建数据
   * @returns {Promise<object|null>} 创建的记录；已取消时为 null
   */
  persistUnlessCancelled: async function (jobId, documentRecord) {
    return writeTransaction(async (tx) => {
      const job = await tx.document_index_jobs.findUnique({
        where: { id: jobId },
        select: { cancelRequested: true, status: true },
      });
      if (
        !job ||
        job.cancelRequested ||
        job.status !== this.statuses.processing
      )
        return null;
      return tx.workspace_documents.create({ data: documentRecord });
    });
  },

  /**
   * 完成替换：新版本成为活动文档，旧版本
   * 不再活动，二者在同一个事务中完成，随后旧版本的向量
   * 排入清理。若任务已取消，或其替换的文档
   * 在此期间被移除，则不做任何变更（旧版本在此之前继续提供服务）。
   * @param {{id: number, workspaceId: number, replacesDocId: string, createdBy?: number|null}} job
   * @param {object} documentRecord - 新版本的 workspace_documents 创建数据
   * @returns {Promise<object|null>} 新记录；未发生替换时为 null
   */
  swapUnlessCancelled: async function (job, documentRecord) {
    return writeTransaction(async (tx) => {
      const current = await tx.document_index_jobs.findUnique({
        where: { id: job.id },
        select: { cancelRequested: true, status: true },
      });
      if (
        !current ||
        current.cancelRequested ||
        current.status !== this.statuses.processing
      )
        return null;

      const previous = await tx.workspace_documents.findFirst({
        where: { workspaceId: job.workspaceId, docId: job.replacesDocId },
      });
      if (!previous) return null;

      const created = await tx.workspace_documents.create({
        data: { ...documentRecord, pinned: previous.pinned, watched: false },
      });
      await tx.workspace_documents.delete({ where: { id: previous.id } });
      await this.enqueuePurge(
        {
          workspaceId: job.workspaceId,
          docpath: previous.docpath,
          targetDocId: previous.docId,
          createdBy: job.createdBy,
        },
        tx
      );
      return created;
    });
  },

  /** 嵌入或替换是否仍在写入该工作区文档路径。 */
  docpathInUse: async function (docpath) {
    const [documents, jobs] = await Promise.all([
      prisma.workspace_documents.count({ where: { docpath: String(docpath) } }),
      prisma.document_index_jobs.count({
        where: {
          docpath: String(docpath),
          operation: { in: [this.operations.embed, this.operations.replace] },
          status: { in: this.activeStatuses },
        },
      }),
    ]);
    return documents + jobs > 0;
  },

  /**
   * 重启后（或 worker 写不进状态之后）没有任何任务在运行：处理被中断的任务。
   * 每次中断计入 `interruptions`，不改 `attempts`；已被打断达到上限的任务
   * 标为失败，不再重试——反复打断往往说明任务本身让进程崩溃。
   * @returns {Promise<{requeued: number, failed: number}>}
   */
  requeueInterrupted: async function (now = new Date()) {
    const limit = this.maxInterruptions();
    const failed = await prisma.document_index_jobs.updateMany({
      where: {
        status: this.statuses.processing,
        interruptions: { gte: limit },
      },
      data: {
        status: this.statuses.failed,
        lockedAt: null,
        interruptions: { increment: 1 },
        lastError: `Interrupted ${limit + 1} times before finishing (restarts or worker failures); not retried automatically.`,
        lastUpdatedAt: now,
      },
    });
    const requeued = await prisma.document_index_jobs.updateMany({
      where: { status: this.statuses.processing },
      data: {
        status: this.statuses.queued,
        lockedAt: null,
        nextRunAt: now,
        interruptions: { increment: 1 },
        lastUpdatedAt: now,
      },
    });
    return { requeued: requeued.count, failed: failed.count };
  },

  /**
   * 清理过了保留期的终态任务：succeeded 与 cancelled 默认保留 30 天，
   * failed 默认保留 90 天（便于事后排查）。
   * @returns {Promise<number>} 删除的任务数
   */
  cleanupTerminal: async function (now = new Date()) {
    const keepDays = positiveIntFromEnv(
      "DOCUMENT_INDEX_JOB_RETENTION_DAYS",
      30
    );
    const keepFailedDays = positiveIntFromEnv(
      "DOCUMENT_INDEX_FAILED_JOB_RETENTION_DAYS",
      90
    );
    const finished = await prisma.document_index_jobs.deleteMany({
      where: {
        status: { in: [this.statuses.succeeded, this.statuses.cancelled] },
        lastUpdatedAt: { lt: new Date(now.getTime() - keepDays * DAY_MS) },
      },
    });
    const failed = await prisma.document_index_jobs.deleteMany({
      where: {
        status: this.statuses.failed,
        lastUpdatedAt: {
          lt: new Date(now.getTime() - keepFailedDays * DAY_MS),
        },
      },
    });
    return finished.count + failed.count;
  },

  /**
   * 手动重试失败的任务（管理员）。同一文档的另一个嵌入或
   * 替换任务仍处于活动时拒绝。
   * @returns {Promise<{job: object|null, error: string|null}>}
   */
  retry: async function (id, workspaceId) {
    // 不是安全整数的 id 不会对应任何任务：按“不存在”处理，不交给 Prisma
    //（NaN 和过大的值都会让它抛错，接口返回 500）。
    if (!Number.isSafeInteger(Number(id)))
      return { job: null, error: "Job not found." };
    return writeTransaction(async (tx) => {
      const job = await tx.document_index_jobs.findFirst({
        where: { id: Number(id), workspaceId: Number(workspaceId) },
      });
      if (!job) return { job: null, error: "Job not found." };
      if (job.status !== this.statuses.failed)
        return { job: null, error: "Only failed jobs can be retried." };
      if (job.operation !== this.operations.purge) {
        const active = await tx.document_index_jobs.findFirst({
          where: {
            workspaceId: job.workspaceId,
            docpath: job.docpath,
            operation: { in: [this.operations.embed, this.operations.replace] },
            status: { in: this.activeStatuses },
          },
        });
        if (active)
          return {
            job: null,
            error: "This document is already being indexed.",
          };
      }
      const updated = await tx.document_index_jobs.update({
        where: { id: job.id },
        data: {
          status: this.statuses.queued,
          attempts: 0,
          nextRunAt: new Date(),
          lockedAt: null,
          cancelRequested: false,
          lastUpdatedAt: new Date(),
        },
      });
      return { job: updated, error: null };
    });
  },

  get: async function (clause = {}) {
    return prisma.document_index_jobs.findFirst({ where: clause });
  },

  /**
   * 进行中的尝试是否应当停下：任务被请求取消，或任务已不存在。
   * 删除工作区会级联删除它的任务行；把“任务不存在”当作“没有取消”，尝试就会在工作区删除之后
   * 继续写入，重建已删除工作区的向量命名空间并写入文档正文（LanceDB 的删除只是标记，旧版本中仍可读出）。
   * @param {number} id
   * @returns {Promise<boolean>}
   */
  isCancelRequested: async function (id) {
    const job = await prisma.document_index_jobs.findUnique({
      where: { id },
      select: { cancelRequested: true },
    });
    return !job || job.cancelRequested === true;
  },

  /** 工作区是否仍有排队中或运行中的任务。 */
  hasActive: async function (workspaceId) {
    const count = await prisma.document_index_jobs.count({
      where: {
        workspaceId: Number(workspaceId),
        status: { in: this.activeStatuses },
      },
    });
    return count > 0;
  },

  /**
   * 工作区最近的任务，按时间倒序。错误详情仅供
   * 管理员查看；成员只能看到任务失败，看不到原因。
   * @param {number} workspaceId
   * @param {{limit?: number, includeErrors?: boolean}} [options]
   */
  forWorkspace: async function (
    workspaceId,
    { limit = 50, includeErrors = false } = {}
  ) {
    const jobs = await prisma.document_index_jobs.findMany({
      where: { workspaceId: Number(workspaceId) },
      orderBy: { id: "desc" },
      take: limit,
    });

    // UI 给任务打标签所需的信息：文档标题，对于替换任务
    // 还有被替换版本的路径（在它仍是活动版本时）。
    const replacedIds = jobs
      .map((job) => job.replacesDocId)
      .filter((docId) => !!docId);
    const replaced = replacedIds.length
      ? await prisma.workspace_documents.findMany({
          where: {
            workspaceId: Number(workspaceId),
            docId: { in: replacedIds },
          },
          select: { docId: true, docpath: true },
        })
      : [];
    const replacedPaths = new Map(
      replaced.map((doc) => [doc.docId, doc.docpath])
    );
    const titles = await this.titlesFor(jobs.map((job) => job.docpath));

    return jobs.map((job) => ({
      ...this.present(job, { includeErrors }),
      title: titles.get(job.docpath) ?? null,
      replacesDocpath: job.replacesDocId
        ? replacedPaths.get(job.replacesDocId) ?? null
        : null,
    }));
  },

  /**
   * 已解析文档的标题。已解析的文件写入后不再变化，
   * 因此标题在进程生命周期内缓存。
   * @param {string[]} docpaths
   * @returns {Promise<Map<string, string>>}
   */
  titlesFor: async function (docpaths = []) {
    const { fileData } = require("../utils/files");
    const titles = new Map();
    for (const docpath of new Set(docpaths)) {
      if (!titleCache.has(docpath)) {
        let title = null;
        try {
          title = (await fileData(docpath))?.title ?? null;
        } catch {
          title = null;
        }
        if (titleCache.size >= 1000) titleCache.clear();
        titleCache.set(docpath, title);
      }
      const title = titleCache.get(docpath);
      if (title) titles.set(docpath, title);
    }
    return titles;
  },

  /** 任务的 API 形态。 */
  present: function (job, { includeErrors = false } = {}) {
    if (!job) return null;
    const { lastError, lockedAt: _lockedAt, ...rest } = job;
    return {
      ...rest,
      hasError: !!lastError,
      ...(includeErrors ? { lastError } : {}),
    };
  },
};

module.exports = { DocumentIndexJob };
