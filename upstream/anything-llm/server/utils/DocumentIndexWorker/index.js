const fs = require("fs");
const path = require("path");
const { DocumentIndexJob } = require("../../models/documentIndexJob");
const { ErrorKind } = require("./errorClassification");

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
 * 在服务进程内逐个执行文档索引任务。
 *
 * - 任务表是事实来源；进度事件只是实时视图。
 * - 每次尝试之前，会先清除同一任务之前的尝试
 *   可能已写入的向量（相同的目标 docId），
 *   因此重试和重启都不会留下重复或孤立的 chunk。
 * - 每次尝试都有硬超时。超时的尝试会被放弃，其 abort signal
 *   会阻止它之后可能仍试图进行的任何写入。
 * - 任务运行期间文档被移除时，该任务不会记录这个文档。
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
    this.cleanupTimer = null;
    // 就绪检查用的心跳（KTD8）：由独立定时器每个轮询周期更新，只表示 worker 循环仍然存活，
    // 与单次索引尝试的时长无关，长时间的入库不会让就绪检查失败。
    this.lastHeartbeatAt = 0;
    this.heartbeatTimer = null;
    this.loopSettled = true;
    // 正在执行的任务（停止时据此说明哪个任务留给下次启动）
    this.currentJobId = null;
    // 认领新任务之前的检查（KTD15）：启动任务把它设为“本实例仍持有租约”，
    // 进程被冻结超过租约有效期后恢复时，在续约发现失去租约之前也不会再认领新任务
    this.claimGuard = () => true;
  }

  /** @param {() => boolean} guard 返回 false（或抛错）时本轮不认领新任务 */
  setClaimGuard(guard) {
    this.claimGuard = typeof guard === "function" ? guard : () => true;
  }

  #mayClaim() {
    try {
      return this.claimGuard() === true;
    } catch {
      return false;
    }
  }

  /** 循环在运行时更新心跳；循环一旦退出就不再更新。 */
  #beat() {
    if (this.running && !this.loopSettled) this.lastHeartbeatAt = Date.now();
  }

  /** @returns {boolean} 循环在运行，且心跳在 3 个轮询周期之内 */
  isAlive(now = Date.now()) {
    return (
      this.running &&
      !this.loopSettled &&
      now - this.lastHeartbeatAt <= 3 * this.pollIntervalMs
    );
  }

  log(text, ...args) {
    console.log(`\x1b[36m[DocumentIndexWorker]\x1b[0m ${text}`, ...args);
  }

  /** 处理因重启而中断的任务，然后启动处理循环与终态任务的定期清理。 */
  async start() {
    if (this.running) return;
    const { requeued, failed } = await DocumentIndexJob.requeueInterrupted();
    if (requeued > 0)
      this.log(`Requeued ${requeued} job(s) interrupted by a restart.`);
    if (failed > 0)
      console.error(
        `\x1b[31m[DocumentIndexWorker]\x1b[0m ${failed} job(s) were interrupted too many times and were marked failed.`
      );
    this.running = true;
    this.loopSettled = false;
    this.loopPromise = this.#loop().finally(() => {
      this.loopSettled = true;
    });
    this.#beat();
    this.heartbeatTimer = setInterval(() => this.#beat(), this.pollIntervalMs);
    this.heartbeatTimer.unref?.();
    // 索引积压的指标在抓取时查询（KTD6）：同一次抓取中的两个仪表共用进行中的那次查询，
    // 查询结束即清掉，不按时间缓存，抓到的总是当前状态。
    const { setIndexJobSource } = require("../observability/metrics");
    let inFlight = null;
    setIndexJobSource(() => {
      if (!inFlight)
        inFlight = DocumentIndexJob.queueStats().finally(() => {
          inFlight = null;
        });
      return inFlight;
    });
    await this.#cleanupTerminalJobs();
    this.cleanupTimer = setInterval(
      () => this.#cleanupTerminalJobs(),
      positiveIntFromEnv("DOCUMENT_INDEX_CLEANUP_INTERVAL_MS", 60 * 60_000)
    );
    this.cleanupTimer.unref?.();
  }

  /**
   * 停止：不再认领新任务，等待进行中的尝试结束（KTD15）。
   * 给了 timeoutMs 且到时仍未结束时返回 drained: false：进程随后退出，进行中的任务保持 processing，
   * 由下次启动时的重新入队接手（计入 interruptions，不计入 attempts）；每次尝试前会先清理同一 docId
   * 的旧向量，因此不会留下重复的 chunk。
   * @param {{timeoutMs?: number}} [options] 不给 timeoutMs 时一直等待
   * @returns {Promise<{drained: boolean, jobId: number|null}>}
   */
  async stop({ timeoutMs } = {}) {
    this.running = false;
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.cleanupTimer = null;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.wake();
    if (!this.loopPromise) return { drained: true, jobId: null };
    const settled = this.loopPromise.then(
      () => true,
      () => true
    );
    if (timeoutMs === undefined) {
      await settled;
      return { drained: true, jobId: null };
    }
    let timer = null;
    const drained = await Promise.race([
      settled,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
      }),
    ]);
    clearTimeout(timer);
    return { drained, jobId: drained ? null : this.currentJobId };
  }

  async #cleanupTerminalJobs() {
    try {
      const removed = await DocumentIndexJob.cleanupTerminal();
      if (removed > 0)
        this.log(`Removed ${removed} finished job(s) past their retention.`);
    } catch (error) {
      this.log("Failed to clean up finished jobs:", error?.message);
    }
  }

  /** 入队后调用，使新任务无需等待下一次轮询即可开始。 */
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
        if (this.#mayClaim()) job = await DocumentIndexJob.claimNext();
      } catch (error) {
        this.log("Failed to claim the next job:", error.message);
      }
      if (job) {
        this.currentJobId = job.id;
        try {
          await this.runJob(job);
        } catch (error) {
          // 绝不让单个任务停止循环（例如瞬时的数据库错误）。
          this.log(`Job ${job.id} stopped unexpectedly:`, error?.message);
          try {
            await DocumentIndexJob.markAttemptFailed(
              job,
              error?.message || "Unknown error",
              { retryable: true, errorKind: ErrorKind.unknown }
            );
          } catch (markError) {
            // 状态都写不进去：留待下一轮认领前统一回收。
            this.needsRecovery = true;
            this.log(
              `Job ${job.id} could not be requeued:`,
              markError?.message
            );
          }
        } finally {
          this.currentJobId = null;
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
   * 将一个已领取的任务运行到下一个状态。每次尝试在一个追踪 span 中执行，
   * 结束时按结果（succeeded、cancelled、retry、failed）记录尝试次数与耗时（KTD6、KTD7）。
   * @param {object} job - 处于 `processing` 状态的任务（来自 `claimNext`）
   * @returns {Promise<string>} 本次尝试的结果
   */
  async runJob(job) {
    const { recordIndexAttempt } = require("../observability/metrics");
    const { withSpan } = require("../observability/tracing");
    const startedAt = process.hrtime.bigint();
    // 意外抛错（交给循环兜底）时保持为 error
    let outcome = "error";
    try {
      return await withSpan(
        "index.job",
        {
          "ckb.index.operation": String(job.operation),
          "ckb.index.job_id": Number(job.id),
          "ckb.index.attempt": Number(job.attempts),
        },
        async (span) => {
          outcome = await this.#attempt(job);
          span?.setAttribute("ckb.index.outcome", outcome);
          return outcome;
        }
      );
    } finally {
      recordIndexAttempt({
        operation: job.operation,
        outcome,
        durationSeconds: Number(process.hrtime.bigint() - startedAt) / 1e9,
      });
    }
  }

  /** runJob 的一次尝试；返回结果标签。 */
  async #attempt(job) {
    const workspace = await this.#loadWorkspace(job.workspaceId);
    if (!workspace) {
      await DocumentIndexJob.markCancelled(
        job.id,
        "Workspace no longer exists."
      );
      return "cancelled";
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
      return await this.#settle(job, workspace, outcome, progress);
    } catch (error) {
      controller.abort();
      const message =
        error instanceof AttemptTimeoutError
          ? error.message
          : error?.message || "Unknown error";
      // 超时与其他意外异常都保持现有的"一律可重试"语义（见类顶部"绝不让
      // 单个任务停止循环"），errorKind 只是给 failed 状态补一个可读的分类标签。
      const errorKind =
        error instanceof AttemptTimeoutError
          ? ErrorKind.timeout
          : ErrorKind.unknown;
      const status = await DocumentIndexJob.markAttemptFailed(job, message, {
        retryable: true,
        errorKind,
      });
      progress(status === "queued" ? "doc_retrying" : "doc_failed", {
        error: message,
      });
      if (status === "failed") {
        await this.#discardTarget(job, workspace);
        await this.#reportPurgeFailure(job, workspace, message);
      }
      this.log(`Job ${job.id} attempt ${job.attempts} failed: ${message}`);
      return status === "queued" ? "retry" : "failed";
    } finally {
      clearTimeout(timer);
      await this.#emitIdleIfDone(workspace);
    }
  }

  /**
   * 工作区是否仍然存在，直接查 Prisma，不经过 Workspace.get()。Workspace.get() 把任何
   * 查询异常（包括瞬时的数据库错误，例如连接中断或 SQLITE_BUSY）都吞成 null，与“工作区
   * 确实已被删除”无法区分；#attempt 一旦把这种异常当成 null，就会调用 markCancelled
   * 把任务永久取消，而不是像其他瞬时错误一样向上抛出、交给 runJob/#loop 的兜底按可重试
   * 的失败处理（见类顶部“绝不让单个任务停止循环”）。这里只需要 worker 用到的列，
   * 顺带省掉 Workspace.get() 预加载的 documents 关联。
   * @param {number} workspaceId
   * @returns {Promise<{id: number, slug: string}|null>} 工作区不存在时为 null；
   *   查询本身失败时异常向上抛出，不在此处吞掉
   */
  #loadWorkspace(workspaceId) {
    const prisma = require("../prisma");
    return prisma.workspaces.findUnique({ where: { id: workspaceId } });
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
          shouldStop: () => DocumentIndexJob.isCancelRequested(job.id),
          persist: (record) =>
            DocumentIndexJob.persistUnlessCancelled(job.id, record),
        });
      }
      case DocumentIndexJob.operations.replace: {
        // 新版本以自己的 docId 嵌入，旧版本继续提供服务；
        // 只有嵌入成功才会把两者互换（在一个事务中）。
        const recorded = await this.#recordedTarget(job);
        if (recorded) return recorded;
        await Document.removeVectors(workspace, job.targetDocId);
        return Document.embedDocument(workspace, job.docpath, {
          docId: job.targetDocId,
          signal,
          shouldStop: () => DocumentIndexJob.isCancelRequested(job.id),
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
   * 对工作区中不再活动的文档做物理清理：
   * 其向量、已存引用的文本（改写为墓碑），以及在没有任何工作区再使用该文件之后，
   * 其向量缓存。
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

  /** @returns {Promise<string>} 结果标签：succeeded、cancelled、retry、failed */
  async #settle(job, workspace, outcome, progress) {
    if (outcome?.cancelled) {
      await DocumentIndexJob.markCancelled(job.id);
      await this.#cleanupCancelled(job, workspace);
      progress("file_removed");
      this.log(`Job ${job.id} cancelled: its document was removed.`);
      return "cancelled";
    }
    if (outcome?.document) {
      const succeeded = await DocumentIndexJob.markSucceeded(job.id);
      if (!succeeded) {
        await DocumentIndexJob.markCancelled(job.id);
        await this.#cleanupCancelled(job, workspace);
      }
      progress(succeeded ? "doc_complete" : "file_removed");
      return succeeded ? "succeeded" : "cancelled";
    }
    const status = await DocumentIndexJob.markAttemptFailed(
      job,
      outcome?.error,
      { retryable: !!outcome?.retryable, errorKind: outcome?.errorKind ?? null }
    );
    progress(status === "queued" ? "doc_retrying" : "doc_failed", {
      error: outcome?.error,
    });
    if (status === "failed") {
      await this.#discardTarget(job, workspace);
      await this.#reportPurgeFailure(job, workspace, outcome?.error);
    }
    this.log(
      `Job ${job.id} attempt ${job.attempts} failed${status === "queued" ? " (will retry)" : ""}: ${outcome?.error}`
    );
    return status === "queued" ? "retry" : "failed";
  }

  /**
   * 被取消的嵌入：删掉它可能写入的向量；该文件不再被任何工作区或活动任务使用时，
   * 同时删除向量缓存（缓存里有文档正文，取消后不能留下）。须在任务离开
   * processing 之后调用，否则它自己会被算作“仍在使用”。
   */
  async #cleanupCancelled(job, workspace) {
    if (job.operation === DocumentIndexJob.operations.purge) return;
    try {
      if (await this.#findRecorded(job)) return;
      const { Document } = require("../../models/documents");
      await Document.removeVectors(workspace, job.targetDocId);
      if (!(await DocumentIndexJob.docpathInUse(job.docpath))) {
        const { purgeVectorCache } = require("../files");
        await purgeVectorCache(job.docpath);
      }
    } catch (error) {
      this.log(`Job ${job.id}: cleanup after cancel failed:`, error?.message);
    }
  }

  /**
   * purge 用尽重试：已移除文档的向量与引用正文可能仍在库中，需要人工处理。
   * 以错误级别记录并写一条事件（指标在 U10 接入）。
   */
  async #reportPurgeFailure(job, workspace, error) {
    if (job.operation !== DocumentIndexJob.operations.purge) return;
    console.error(
      `\x1b[31m[DocumentIndexWorker]\x1b[0m Purge job ${job.id} failed permanently; vectors of document ${job.targetDocId} may remain in workspace ${workspace.slug}.`,
      error
    );
    try {
      const { EventLogs } = require("../../models/eventLogs");
      await EventLogs.logEvent("document_purge_failed", {
        jobId: job.id,
        workspaceSlug: workspace.slug,
        docpath: job.docpath,
        docId: job.targetDocId,
        error: String(error || "Unknown error").slice(0, 500),
      });
    } catch {
      // EventLogs 自身已记录写入失败
    }
  }

  /**
   * 不会再重试的嵌入或替换，会让其目标 docId 保持非活动状态；
   * 清除其最后一次尝试写入的所有内容（尽力而为，并记录日志）。
   * 被替换文档的旧版本不受影响。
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

  /** 现有嵌入进度流（SSE）的实时进度。 */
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
 * 将文档嵌入工作区的任务入队并唤醒 worker。立即返回；
 * 调用方上报这些任务，客户端通过任务状态 API
 * （或实时进度流）跟踪它们。
 * @param {{id: number, slug: string}} workspace
 * @param {string[]} docpaths
 * @param {number|null} userId
 * @returns {Promise<{jobs: object[], alreadyIndexed: string[]}>} 这些任务
 *   （已存在的活动任务会被复用）；已经是工作区活动文档的路径不再入队
 */
async function enqueueEmbeds(workspace, docpaths = [], userId = null) {
  const jobs = [];
  const alreadyIndexed = [];
  for (const docpath of docpaths) {
    const { job, alreadyIndexed: indexed } = await DocumentIndexJob.enqueue({
      workspaceId: workspace.id,
      docpath,
      createdBy: userId,
    });
    if (indexed) alreadyIndexed.push(docpath);
    else jobs.push(DocumentIndexJob.present(job));
  }
  if (jobs.length > 0) {
    const { emitProgress } = require("../EmbeddingWorkerManager");
    emitProgress(workspace.slug, {
      type: "batch_starting",
      workspaceSlug: workspace.slug,
      userId,
      filenames: jobs.map((job) => job.docpath),
      totalDocs: jobs.length,
    });
    DocumentIndexWorker.instance().wake();
  }
  return { jobs, alreadyIndexed };
}

/**
 * 将用上传的新版本替换工作区活动文档的任务入队。上传文件现在就解析；
 * 嵌入在后台进行，新版本只有在完全成功后
 * 才会成为活动版本（替换旧版本）。
 * @param {{id: number, slug: string}} workspace
 * @param {{replaces: string, file: {filename: string, originalname: string}, userId?: number|null}} params
 * @returns {Promise<{status: number, job?: object, document?: object, error?: string}>}
 */
/**
 * 删除还没有交给 collector 的上传文件（multer 已经把它写进 collector 的热目录）。
 * 交给 collector 之后由 collector 负责清理。
 * @param {{path?: string, filename?: string}|null|undefined} file
 */
async function discardUnprocessedUpload(file) {
  if (!file?.path || !file?.filename) return;
  // 只删除 multer 为本次请求生成的那个文件。
  if (path.basename(file.path) !== file.filename) return;
  try {
    await fs.promises.rm(file.path, { force: true });
  } catch (error) {
    console.error(
      "[DocumentIndexWorker] failed to remove an unprocessed upload:",
      error.message
    );
  }
}

async function enqueueReplacement(
  workspace,
  { replaces, file, userId = null }
) {
  // 404、400、409、collector 离线或意外异常时，上传的文件不能留在热目录里。
  let handedToCollector = false;
  try {
    return await queueReplacement(workspace, {
      replaces,
      file,
      userId,
      onHandOff: () => (handedToCollector = true),
    });
  } finally {
    if (!handedToCollector) await discardUnprocessedUpload(file);
  }
}

// 正在解析新版本的替换（工作区 id:被替换的 docId）。解析在入队之前，
// 这里先占位，第二个请求在调用 collector 之前就得到 409（单实例由租约保证）。
const replacementsInFlight = new Set();
const REPLACEMENT_IN_PROGRESS =
  "A new version of this document is already being indexed.";

async function queueReplacement(
  workspace,
  { replaces, file, userId, onHandOff }
) {
  const { Document } = require("../../models/documents");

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
      error: REPLACEMENT_IN_PROGRESS,
      job: DocumentIndexJob.present(pending),
    };

  // 查询与占位之间没有 await，同一进程内不会有两个请求同时通过。
  const reservation = `${workspace.id}:${previous.docId}`;
  if (replacementsInFlight.has(reservation))
    return { status: 409, error: REPLACEMENT_IN_PROGRESS };
  replacementsInFlight.add(reservation);
  try {
    return await parseAndEnqueueReplacement(workspace, {
      previous,
      file,
      userId,
      onHandOff,
    });
  } finally {
    replacementsInFlight.delete(reservation);
  }
}

async function parseAndEnqueueReplacement(
  workspace,
  { previous, file, userId, onHandOff }
) {
  const { CollectorApi } = require("../collectorApi");
  const Collector = new CollectorApi();
  if (!(await Collector.online()))
    return { status: 500, error: "Document processing API is not online." };
  onHandOff();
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
  const { job, created } = await DocumentIndexJob.enqueue({
    workspaceId: workspace.id,
    docpath: document.location,
    operation: DocumentIndexJob.operations.replace,
    replacesDocId: previous.docId,
    createdBy: userId,
  });
  // 另一个实例或绕过占位的请求已经建好替换任务（部分唯一索引兜底）。
  if (!created)
    return {
      status: 409,
      error: REPLACEMENT_IN_PROGRESS,
      job: DocumentIndexJob.present(job),
    };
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
