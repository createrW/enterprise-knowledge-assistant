const { DocumentIndexJob } = require("../../models/documentIndexJob");

function positiveIntFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

class AttemptTimeoutError extends Error {
  constructor(ms) {
    super(`Indexing attempt timed out after ${Math.round(ms / 1000)}s.`);
    this.name = "AttemptTimeoutError";
  }
}

/**
 * Executes document index jobs one at a time inside the server process.
 *
 * - The job table is the source of truth; progress events are only a live view.
 * - Before every attempt the vectors a previous attempt of the same job may have
 *   written (same target docId) are removed, so retries and restarts never leave
 *   duplicate or orphaned chunks.
 * - Each attempt has a hard timeout. A timed-out attempt is abandoned and its
 *   abort signal blocks any write it might still try to make later.
 * - A job whose document is removed while it runs never records that document.
 */
class DocumentIndexWorker {
  static #instance = null;

  /** @returns {DocumentIndexWorker} */
  static instance() {
    if (!DocumentIndexWorker.#instance)
      DocumentIndexWorker.#instance = new DocumentIndexWorker();
    return DocumentIndexWorker.#instance;
  }

  constructor({
    pollIntervalMs = positiveIntFromEnv("DOCUMENT_INDEX_POLL_MS", 2_000),
    attemptTimeoutMs = positiveIntFromEnv(
      "DOCUMENT_INDEX_ATTEMPT_TIMEOUT_MS",
      10 * 60_000
    ),
  } = {}) {
    this.pollIntervalMs = pollIntervalMs;
    this.attemptTimeoutMs = attemptTimeoutMs;
    this.running = false;
    this.wakeUp = null;
    this.loopPromise = null;
    // 兜底改状态也失败时置位，下一轮认领前回收卡在 processing 的任务。
    this.needsRecovery = false;
  }

  log(text, ...args) {
    console.log(`\x1b[36m[DocumentIndexWorker]\x1b[0m ${text}`, ...args);
  }

  /** Requeue jobs interrupted by a restart, then start the processing loop. */
  async start() {
    if (this.running) return;
    const requeued = await DocumentIndexJob.requeueInterrupted();
    if (requeued > 0)
      this.log(`Requeued ${requeued} job(s) interrupted by a restart.`);
    this.running = true;
    this.loopPromise = this.#loop();
  }

  async stop() {
    this.running = false;
    this.wake();
    await this.loopPromise;
  }

  /** Called after enqueueing so new work starts without waiting for the next poll. */
  wake() {
    this.wakeUp?.();
  }

  async #loop() {
    while (this.running) {
      let job = null;
      if (this.needsRecovery) {
        try {
          // 单 worker 空闲时，所有 processing 任务都是被中断的。
          await DocumentIndexJob.requeueInterrupted();
          this.needsRecovery = false;
        } catch (error) {
          this.log("Failed to requeue stuck jobs:", error?.message);
        }
      }
      try {
        job = await DocumentIndexJob.claimNext();
      } catch (error) {
        this.log("Failed to claim the next job:", error.message);
      }
      if (job) {
        try {
          await this.runJob(job);
        } catch (error) {
          // Never let one job stop the loop (e.g. a transient database error).
          this.log(`Job ${job.id} stopped unexpectedly:`, error?.message);
          try {
            await DocumentIndexJob.markAttemptFailed(
              job,
              error?.message || "Unknown error",
              { retryable: true }
            );
          } catch (markError) {
            // 状态都写不进去：留待下一轮认领前统一回收。
            this.needsRecovery = true;
            this.log(
              `Job ${job.id} could not be requeued:`,
              markError?.message
            );
          }
        }
        continue;
      }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, this.pollIntervalMs);
        this.wakeUp = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wakeUp = null;
    }
  }

  /**
   * Run one claimed job to its next state.
   * @param {object} job - a job in `processing` state (from `claimNext`)
   */
  async runJob(job) {
    const { Workspace } = require("../../models/workspace");
    const workspace = await Workspace.get({ id: job.workspaceId });
    if (!workspace) {
      await DocumentIndexJob.markCancelled(
        job.id,
        "Workspace no longer exists."
      );
      return;
    }

    const controller = new AbortController();
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new AttemptTimeoutError(this.attemptTimeoutMs));
      }, this.attemptTimeoutMs);
    });

    const progress = this.#progress(workspace, job);
    progress("doc_starting");
    try {
      const outcome = await Promise.race([
        this.#execute(job, workspace, controller.signal),
        timeout,
      ]);
      await this.#settle(job, workspace, outcome, progress);
    } catch (error) {
      controller.abort();
      const message =
        error instanceof AttemptTimeoutError
          ? error.message
          : error?.message || "Unknown error";
      const status = await DocumentIndexJob.markAttemptFailed(job, message, {
        retryable: true,
      });
      progress(status === "queued" ? "doc_retrying" : "doc_failed", {
        error: message,
      });
      if (status === "failed") await this.#discardTarget(job, workspace);
      this.log(`Job ${job.id} attempt ${job.attempts} failed: ${message}`);
    } finally {
      clearTimeout(timer);
      await this.#emitIdleIfDone(workspace);
    }
  }

  async #execute(job, workspace, signal) {
    const { Document } = require("../../models/documents");
    switch (job.operation) {
      case DocumentIndexJob.operations.embed: {
        const recorded = await this.#recordedTarget(job);
        if (recorded) return recorded;
        await Document.removeVectors(workspace, job.targetDocId);
        return Document.embedDocument(workspace, job.docpath, {
          docId: job.targetDocId,
          signal,
          persist: (record) =>
            DocumentIndexJob.persistUnlessCancelled(job.id, record),
        });
      }
      case DocumentIndexJob.operations.replace: {
        // The new version is embedded under its own docId while the old version
        // keeps serving; only a successful embed swaps them (one transaction).
        const recorded = await this.#recordedTarget(job);
        if (recorded) return recorded;
        await Document.removeVectors(workspace, job.targetDocId);
        return Document.embedDocument(workspace, job.docpath, {
          docId: job.targetDocId,
          signal,
          persist: (record) =>
            DocumentIndexJob.swapUnlessCancelled(job, record),
        });
      }
      case DocumentIndexJob.operations.purge:
        return this.#purge(job, workspace);
      default:
        return {
          document: null,
          error: `Unsupported operation ${job.operation}.`,
          retryable: false,
        };
    }
  }

  /**
   * 目标 docId 已入库（上次尝试已提交，只是收尾失败）时返回成功结果，
   * 重试不得再清向量或重嵌入。
   */
  async #recordedTarget(job) {
    const existing = await this.#findRecorded(job);
    return existing
      ? { document: existing, error: null, retryable: false }
      : null;
  }

  #findRecorded(job) {
    const prisma = require("../prisma");
    return prisma.workspace_documents.findFirst({
      where: { workspaceId: job.workspaceId, docId: job.targetDocId },
    });
  }

  /**
   * Physical cleanup of a document that is no longer active in a workspace:
   * its vectors, the text of stored citations (rewritten as tombstones) and, once
   * no workspace uses the file any more, its vector cache.
   */
  async #purge(job, workspace) {
    const { Document } = require("../../models/documents");
    const removed = await Document.removeVectors(workspace, job.targetDocId);
    if (!removed)
      return {
        document: null,
        error: "Vector removal failed.",
        retryable: true,
      };

    const { tombstoneStoredSources } = require("../helpers/chat/sources");
    await tombstoneStoredSources(workspace.id, job.targetDocId);

    if (!(await DocumentIndexJob.docpathInUse(job.docpath))) {
      const { purgeVectorCache } = require("../files");
      await purgeVectorCache(job.docpath);
    }
    return { document: true, error: null, retryable: false };
  }

  async #settle(job, workspace, outcome, progress) {
    if (outcome?.cancelled) {
      await DocumentIndexJob.markCancelled(job.id);
      progress("file_removed");
      this.log(`Job ${job.id} cancelled: its document was removed.`);
      return;
    }
    if (outcome?.document) {
      const succeeded = await DocumentIndexJob.markSucceeded(job.id);
      if (!succeeded) await DocumentIndexJob.markCancelled(job.id);
      progress(succeeded ? "doc_complete" : "file_removed");
      return;
    }
    const status = await DocumentIndexJob.markAttemptFailed(
      job,
      outcome?.error,
      { retryable: !!outcome?.retryable }
    );
    progress(status === "queued" ? "doc_retrying" : "doc_failed", {
      error: outcome?.error,
    });
    if (status === "failed") await this.#discardTarget(job, workspace);
    this.log(
      `Job ${job.id} attempt ${job.attempts} failed${status === "queued" ? " (will retry)" : ""}: ${outcome?.error}`
    );
  }

  /**
   * An embed or replace that will not be retried leaves its target docId
   * inactive; remove whatever its last attempt wrote (best effort, logged).
   * The previous version of a replaced document is not touched.
   */
  async #discardTarget(job, workspace) {
    if (job.operation === DocumentIndexJob.operations.purge) return;
    try {
      // 已入库的文档正在服务，其向量不能删。
      if (await this.#findRecorded(job)) return;
      const { Document } = require("../../models/documents");
      await Document.removeVectors(workspace, job.targetDocId);
    } catch (error) {
      this.log(`Job ${job.id}: failed to remove its vectors:`, error?.message);
    }
  }

  /** Live progress for the existing embedding progress stream (SSE). */
  #progress(workspace, job) {
    const { emitProgress } = require("../EmbeddingWorkerManager");
    return (type, extra = {}) => {
      if (job.operation === DocumentIndexJob.operations.purge) return;
      emitProgress(workspace.slug, {
        type,
        workspaceSlug: workspace.slug,
        userId: job.createdBy,
        filename: job.docpath,
        jobId: job.id,
        attempt: job.attempts,
        maxAttempts: job.maxAttempts,
        ...extra,
      });
    };
  }

  async #emitIdleIfDone(workspace) {
    let active = true;
    try {
      active = await DocumentIndexJob.hasActive(workspace.id);
    } catch (error) {
      this.log("Failed to check for remaining jobs:", error?.message);
    }
    if (active) return;
    const { emitProgress } = require("../EmbeddingWorkerManager");
    emitProgress(workspace.slug, {
      type: "all_complete",
      workspaceSlug: workspace.slug,
    });
  }
}

/**
 * Queue embeds of documents into a workspace and wake the worker. Returns right
 * away; callers report the jobs and clients follow them via the job status API
 * (or the live progress stream).
 * @param {{id: number, slug: string}} workspace
 * @param {string[]} docpaths
 * @param {number|null} userId
 * @returns {Promise<object[]>} the jobs (existing active jobs are reused)
 */
async function enqueueEmbeds(workspace, docpaths = [], userId = null) {
  const jobs = [];
  for (const docpath of docpaths) {
    const { job } = await DocumentIndexJob.enqueue({
      workspaceId: workspace.id,
      docpath,
      createdBy: userId,
    });
    jobs.push(DocumentIndexJob.present(job));
  }
  if (jobs.length > 0) {
    const { emitProgress } = require("../EmbeddingWorkerManager");
    emitProgress(workspace.slug, {
      type: "batch_starting",
      workspaceSlug: workspace.slug,
      userId,
      filenames: docpaths,
      totalDocs: docpaths.length,
    });
    DocumentIndexWorker.instance().wake();
  }
  return jobs;
}

/**
 * Queue the replacement of an active workspace document by an uploaded new
 * version. The upload is parsed now; embedding happens in the background and the
 * new version only becomes active (replacing the old one) once it fully succeeds.
 * @param {{id: number, slug: string}} workspace
 * @param {{replaces: string, file: {filename: string, originalname: string}, userId?: number|null}} params
 * @returns {Promise<{status: number, job?: object, document?: object, error?: string}>}
 */
async function enqueueReplacement(
  workspace,
  { replaces, file, userId = null }
) {
  const { Document } = require("../../models/documents");
  const { CollectorApi } = require("../collectorApi");

  const previous = replaces
    ? await Document.get({
        workspaceId: workspace.id,
        docpath: String(replaces),
      })
    : null;
  if (!previous)
    return {
      status: 404,
      error: "Document to replace was not found in this workspace.",
    };
  if (!file) return { status: 400, error: "No file was uploaded." };

  const pending = await DocumentIndexJob.get({
    workspaceId: workspace.id,
    replacesDocId: previous.docId,
    status: { in: DocumentIndexJob.activeStatuses },
  });
  if (pending)
    return {
      status: 409,
      error: "A new version of this document is already being indexed.",
      job: DocumentIndexJob.present(pending),
    };

  const Collector = new CollectorApi();
  if (!(await Collector.online()))
    return { status: 500, error: "Document processing API is not online." };
  const { success, reason, documents } = await Collector.processDocument(
    file.filename,
    {},
    { originalFilename: file.originalname }
  );
  if (!success || !documents?.length)
    return {
      status: 500,
      error: reason || "Failed to process the new version.",
    };

  const document = documents[0];
  const { job } = await DocumentIndexJob.enqueue({
    workspaceId: workspace.id,
    docpath: document.location,
    operation: DocumentIndexJob.operations.replace,
    replacesDocId: previous.docId,
    createdBy: userId,
  });
  const { emitProgress } = require("../EmbeddingWorkerManager");
  emitProgress(workspace.slug, {
    type: "batch_starting",
    workspaceSlug: workspace.slug,
    userId,
    filenames: [document.location],
    totalDocs: 1,
  });
  DocumentIndexWorker.instance().wake();
  return {
    status: 200,
    job: DocumentIndexJob.present(job),
    document: { id: document.id, location: document.location },
  };
}

module.exports = {
  DocumentIndexWorker,
  AttemptTimeoutError,
  enqueueEmbeds,
  enqueueReplacement,
};
