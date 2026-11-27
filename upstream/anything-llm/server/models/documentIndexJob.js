const { v4: uuidv4 } = require("uuid");
const prisma = require("../utils/prisma");
const { writeTransaction } = require("../utils/prisma/writeTransaction");

/** docpath -> title of the parsed document (parsed files are immutable). */
const titleCache = new Map();

function positiveIntFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/**
 * Persistent queue of document indexing work, executed by the single in-process
 * DocumentIndexWorker. Every status change is a conditional update, so a job can
 * only move along the state machine:
 *
 *   queued -> processing -> succeeded | failed | cancelled
 *              processing -> queued (retryable failure, or recovery after a restart)
 *   failed -> queued (manual retry by an administrator)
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
  // Purges make removed documents disappear physically; they run before new work.
  priorities: Object.freeze({ normal: 0, purge: 10 }),

  /** Delay before retry number `attempt` (1-based): 10s, 20s, 40s, then capped at 60s. */
  backoffMs: function (attempt = 1) {
    const base = positiveIntFromEnv("DOCUMENT_INDEX_RETRY_BASE_MS", 10_000);
    const max = positiveIntFromEnv("DOCUMENT_INDEX_RETRY_MAX_MS", 60_000);
    return Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  },

  /**
   * Queue an embed (or replace) of a document into a workspace. Only one such job
   * may be active per workspace document: if one exists it is returned instead.
   * The document id the job will write is fixed now, so retries and restarts
   * always clean up and rewrite the same document.
   * @param {{workspaceId: number, docpath: string, operation?: "embed"|"replace", replacesDocId?: string|null, createdBy?: number|null, maxAttempts?: number}} params
   * @returns {Promise<{job: object, created: boolean}>}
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
    return writeTransaction(async (tx) => {
      const existing = await tx.document_index_jobs.findFirst({
        where: {
          workspaceId: Number(workspaceId),
          docpath: String(docpath),
          operation: { in: [this.operations.embed, this.operations.replace] },
          status: { in: this.activeStatuses },
        },
      });
      if (existing) return { job: existing, created: false };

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
   * Queue the physical removal of a document's vectors from a workspace.
   * @param {{workspaceId: number, docpath: string, targetDocId: string, createdBy?: number|null}} params
   * @param {object} [tx] - prisma transaction client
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
   * Take the next runnable job: highest priority, then oldest due. The status
   * change is conditional, so a job is never handed out twice.
   * @param {Date} [now]
   * @returns {Promise<object|null>} the job, now `processing` with `attempts` incremented
   */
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
   * @returns {Promise<boolean>} false when the job is no longer running or its
   *   document was removed meanwhile (the caller then records it as cancelled)
   */
  markSucceeded: async function (id, now = new Date()) {
    const { count } = await prisma.document_index_jobs.updateMany({
      where: { id, status: this.statuses.processing, cancelRequested: false },
      data: {
        status: this.statuses.succeeded,
        lockedAt: null,
        lastError: null,
        lastUpdatedAt: now,
      },
    });
    return count === 1;
  },

  /**
   * Record a failed attempt. Retryable failures go back to the queue with backoff
   * until `maxAttempts` is reached; everything else fails the job immediately.
   * @param {{id: number, attempts: number, maxAttempts: number}} job
   * @param {string} error
   * @param {{retryable?: boolean, now?: Date}} [options]
   * @returns {Promise<"queued"|"failed"|null>} the new status, or null if the job was not processing
   */
  markAttemptFailed: async function (
    job,
    error,
    { retryable = true, now = new Date() } = {}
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
            lastUpdatedAt: now,
          }
        : {
            status: this.statuses.failed,
            lockedAt: null,
            lastError: String(error || "Unknown error").slice(0, 2000),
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
   * The document behind active embed/replace jobs was removed: cancel queued jobs
   * and flag running ones so the worker gives up before recording the document.
   * Call inside the transaction that deletes the workspace document.
   * @param {number} workspaceId
   * @param {string} docpath
   * @param {object} [tx] - prisma transaction client
   * @returns {Promise<{cancelled: number, flagged: number}>}
   */
  cancelActiveFor: async function (
    workspaceId,
    docpath,
    tx = prisma,
    docId = null
  ) {
    // Jobs writing this document path, and replacements of the removed document.
    const where = {
      workspaceId: Number(workspaceId),
      operation: { in: [this.operations.embed, this.operations.replace] },
      OR: [
        { docpath: String(docpath) },
        ...(docId ? [{ replacesDocId: String(docId) }] : []),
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
   * Cancel an embed that is still waiting in the queue (it has not started yet).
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
   * Record the document for a finished embed unless the job was cancelled in the
   * meantime. Runs in one transaction with the cancellation check, so it cannot
   * interleave with `removeDocuments`.
   * @param {number} jobId
   * @param {object} documentRecord - workspace_documents create data
   * @returns {Promise<object|null>} the created record, or null when cancelled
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
   * Finish a replace: the new version becomes the active document and the old one
   * stops being active, in one transaction, then the old version's vectors are
   * queued for purging. Nothing changes if the job was cancelled or the document
   * it replaces was removed meanwhile (the old version keeps serving until then).
   * @param {{id: number, workspaceId: number, replacesDocId: string, createdBy?: number|null}} job
   * @param {object} documentRecord - workspace_documents create data for the new version
   * @returns {Promise<object|null>} the new record, or null when nothing was swapped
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

  /** Whether an embed or replace is still writing this workspace document path. */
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
   * After a restart nothing is running: put interrupted jobs back in the queue.
   * The interrupted attempt is not counted against the job.
   * @returns {Promise<number>} jobs requeued
   */
  requeueInterrupted: async function (now = new Date()) {
    const { count } = await prisma.document_index_jobs.updateMany({
      where: { status: this.statuses.processing },
      data: {
        status: this.statuses.queued,
        lockedAt: null,
        nextRunAt: now,
        attempts: { decrement: 1 },
        lastUpdatedAt: now,
      },
    });
    return count;
  },

  /**
   * Manually retry a failed job (administrators). Refused while another embed or
   * replace of the same document is active.
   * @returns {Promise<{job: object|null, error: string|null}>}
   */
  retry: async function (id, workspaceId) {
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

  /** Whether the job was asked to stop (its document was removed). */
  isCancelRequested: async function (id) {
    const job = await prisma.document_index_jobs.findUnique({
      where: { id },
      select: { cancelRequested: true },
    });
    return !!job?.cancelRequested;
  },

  /** Whether the workspace still has queued or running jobs. */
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
   * Recent jobs of a workspace, newest first. Error details are only for
   * administrators; members see that a job failed, not why.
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

    // What the UI needs to label a job: the document title, and for replacements
    // the path of the version being replaced (while it is still the active one).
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
   * Titles of parsed documents. Parsed files never change once written, so the
   * titles are cached for the life of the process.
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

  /** API shape of a job. */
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
