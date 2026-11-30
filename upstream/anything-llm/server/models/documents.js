const { v4: uuidv4 } = require("uuid");
const { getVectorDbClass } = require("../utils/helpers");
const prisma = require("../utils/prisma");
const { writeTransaction } = require("../utils/prisma/writeTransaction");
const { Telemetry } = require("./telemetry");
const { EventLogs } = require("./eventLogs");
const { safeJsonParse } = require("../utils/http");
const { getModelTag } = require("../endpoints/utils");

const Document = {
  writable: ["pinned", "watched", "lastUpdatedAt"],
  /**
   * @param {import("@prisma/client").workspace_documents} document - Document PrismaRecord
   * @returns {{
   *  metadata: (null|object),
   *  type: import("./documentSyncQueue.js").validFileType,
   *  source: string
   * }}
   */
  parseDocumentTypeAndSource: function (document) {
    const metadata = safeJsonParse(document.metadata, null);
    if (!metadata) return { metadata: null, type: null, source: null };
    if (typeof metadata.chunkSource !== "string")
      return { metadata, type: null, source: null };

    // Parse the correct type of source and its original source path.
    const idx = metadata.chunkSource.indexOf("://");
    const [type, source] = [
      metadata.chunkSource.slice(0, idx),
      metadata.chunkSource.slice(idx + 3),
    ];
    return { metadata, type, source: this._stripSource(source, type) };
  },

  forWorkspace: async function (workspaceId = null) {
    if (!workspaceId) return [];
    return await prisma.workspace_documents.findMany({
      where: { workspaceId },
    });
  },

  delete: async function (clause = {}) {
    try {
      await prisma.workspace_documents.deleteMany({ where: clause });
      return true;
    } catch (error) {
      console.error(error.message);
      return false;
    }
  },

  get: async function (clause = {}) {
    try {
      const document = await prisma.workspace_documents.findFirst({
        where: clause,
      });
      return document || null;
    } catch (error) {
      console.error(error.message);
      return null;
    }
  },

  where: async function (
    clause = {},
    limit = null,
    orderBy = null,
    include = null,
    select = null
  ) {
    try {
      const results = await prisma.workspace_documents.findMany({
        where: clause,
        ...(limit !== null ? { take: limit } : {}),
        ...(orderBy !== null ? { orderBy } : {}),
        ...(include !== null ? { include } : {}),
        ...(select !== null ? { select: { ...select } } : {}),
      });
      return results;
    } catch (error) {
      console.error(error.message);
      return [];
    }
  },

  /**
   * 把一个已解析的文档以 `docId` 嵌入工作区，并记录为
   * 工作区的活动文档。由同步的 `addDocuments` 路径和
   * 后台 DocumentIndexWorker 共用。
   *
   * @param {import("@prisma/client").workspaces} workspace
   * @param {string} docpath - 已解析文档 JSON 的位置
   * @param {Object} [options]
   * @param {string} [options.docId] - 写入文档所用的 id（由索引任务预先分配）
   * @param {AbortSignal|null} [options.signal] - 触发后在任何写入之前中止
   * @param {(() => Promise<boolean>)|null} [options.shouldStop] - 每批嵌入前检查；
   *   返回 true 时停止（索引任务已取消），结果标记为 cancelled
   * @param {(() => Promise<boolean>)|null} [options.persist] - 代替默认的 create 写入 workspace_documents
   *   记录；返回 false 表示该文档不得被记录
   *   （例如其索引任务已取消），此时会删除它的向量
   * @returns {Promise<{document: object|null, error: string|null, retryable: boolean, errorKind?: string, cancelled?: boolean}>}
   */
  embedDocument: async function (
    workspace,
    docpath,
    { docId = uuidv4(), signal = null, persist = null, shouldStop = null } = {}
  ) {
    const VectorDb = getVectorDbClass();
    const { fileData } = require("../utils/files");
    const {
      ErrorKind,
      classifyEmbedderError,
    } = require("../utils/DocumentIndexWorker/errorClassification");

    let data = null;
    try {
      data = await fileData(docpath);
    } catch (error) {
      console.error(error.message);
    }
    // 源文件缺失或无法读取不会自行恢复：永不重试。
    if (!data)
      return {
        document: null,
        error: "Failed to load file data",
        retryable: false,
        errorKind: ErrorKind.missingSource,
      };

    // 页码映射和原件的位置保留在文档文件中：它们既不是工作区文档元数据，
    // 也不是向量元数据。
    const {
      pageOffsets = null,
      originalPath: _originalPath,
      ...documentData
    } = data;
    const { pageContent: _pageContent, ...metadata } = documentData;
    const newDoc = {
      docId,
      filename: docpath.split(/[/\\]/).pop(),
      docpath,
      workspaceId: workspace.id,
      metadata: JSON.stringify(metadata),
    };

    let vectorized = false;
    let error = null;
    let stopped = false;
    let errorStatus;
    try {
      ({
        vectorized,
        error,
        cancelled: stopped = false,
        errorStatus,
      } = await VectorDb.addDocumentToNamespace(
        workspace.slug,
        { ...documentData, docId },
        docpath,
        false,
        { signal, pageOffsets, shouldStop }
      ));
    } catch (vectorizeError) {
      error = vectorizeError.message || "Unknown error";
      errorStatus = vectorizeError.status;
    }
    // 任务在嵌入途中被取消：不重试，可能已写入的向量由 worker 清理。
    if (stopped)
      return { document: null, error: null, retryable: false, cancelled: true };
    if (!vectorized) {
      const { kind, retryable } = classifyEmbedderError({
        status: errorStatus,
      });
      return {
        document: null,
        error: error || "Unknown error",
        retryable,
        errorKind: kind,
      };
    }

    try {
      if (signal?.aborted) throw new Error("Embedding attempt was aborted.");
      const recorded = persist
        ? await persist(newDoc)
        : await prisma.workspace_documents.create({ data: newDoc });
      if (!recorded) {
        await this.removeVectors(workspace, docId);
        return {
          document: null,
          error: null,
          retryable: false,
          cancelled: true,
        };
      }
      return { document: recorded, error: null, retryable: false };
    } catch (persistError) {
      console.error(persistError.message);
      // 记录已存在（如重试撞上 docId 唯一约束）时向量属于生效文档，不能删；
      // 查询本身失败时也宁可留下孤儿向量，下次尝试开头会清理。
      let alreadyRecorded = true;
      try {
        alreadyRecorded = !!(await prisma.workspace_documents.findFirst({
          where: { workspaceId: workspace.id, docId },
        }));
      } catch (checkError) {
        console.error(checkError.message);
      }
      if (!alreadyRecorded) await this.removeVectors(workspace, docId);
      return {
        document: null,
        error: persistError.message || "Failed to save document record",
        retryable: true,
      };
    }
  },

  /**
   * 删除工作区 namespace 中为 `docId` 写入的所有向量，以及其
   * document_vectors 行。对从未被记录的文档调用也是安全的。
   * @param {import("@prisma/client").workspaces} workspace
   * @param {string} docId
   * @returns {Promise<boolean>} 向量数据库拒绝删除、或 document_vectors 行没有删掉时为 false
   */
  removeVectors: async function (workspace, docId) {
    const VectorDb = getVectorDbClass();
    try {
      const deleted = await VectorDb.deleteDocumentFromNamespace(
        workspace.slug,
        docId
      );
      if (deleted === false) return false;
      const { DocumentVectors } = require("./vectors");
      // 行没有删掉时如实返回 false：清理任务据此重试，而不是留下孤儿记录还报告成功
      if ((await DocumentVectors.delete({ docId })) === false) return false;
      return true;
    } catch (error) {
      console.error(
        `Failed to remove vectors for document ${docId}:`,
        error.message
      );
      return false;
    }
  },

  addDocuments: async function (workspace, additions = [], userId = null) {
    if (additions.length === 0)
      return { failedToEmbed: [], errors: [], embedded: [] };
    const { emitProgress } = require("../utils/EmbeddingWorkerManager");
    const embedded = [];
    const failedToEmbed = [];
    const errors = new Set();

    emitProgress(workspace.slug, {
      type: "batch_starting",
      workspaceSlug: workspace.slug,
      userId,
      filenames: additions,
      totalDocs: additions.length,
    });

    for (const [index, path] of additions.entries()) {
      const docProgress = {
        workspaceSlug: workspace.slug,
        userId,
        filename: path,
        docIndex: index,
        totalDocs: additions.length,
      };

      emitProgress(workspace.slug, { type: "doc_starting", ...docProgress });
      global.__embeddingProgress = {
        workspaceSlug: workspace.slug,
        filename: path,
        userId,
      };

      const { document, error } = await this.embedDocument(workspace, path);
      if (!document) {
        console.error("Failed to embed", path, error);
        failedToEmbed.push(path.split(/[/\\]/).pop());
        errors.add(error || "Unknown error");
        emitProgress(workspace.slug, {
          type: "doc_failed",
          ...docProgress,
          error: error || "Unknown error",
        });
        continue;
      }

      embedded.push(path);
      emitProgress(workspace.slug, { type: "doc_complete", ...docProgress });
    }

    global.__embeddingProgress = null;

    emitProgress(workspace.slug, {
      type: "all_complete",
      workspaceSlug: workspace.slug,
      userId,
      totalDocs: additions.length,
      embedded: embedded.length,
      failed: failedToEmbed.length,
    });

    await Telemetry.sendTelemetry("documents_embedded_in_workspace", {
      LLMSelection: process.env.LLM_PROVIDER || "openai",
      Embedder: process.env.EMBEDDING_ENGINE || "inherit",
      VectorDbSelection: process.env.VECTOR_DB || "lancedb",
      TTSSelection: process.env.TTS_PROVIDER || "native",
      LLMModel: getModelTag(),
    });
    await EventLogs.logEvent(
      "workspace_documents_added",
      {
        workspaceName: workspace?.name || "Unknown Workspace",
        numberOfDocumentsAdded: additions.length,
      },
      userId
    );
    return { failedToEmbed, errors: Array.from(errors), embedded };
  },

  /**
   * 从工作区移除文档。
   *
   * 在一个事务中：仍在处理该文档的索引任务被取消，
   * 删除 workspace_documents 记录（此后检索、上下文补全和引用
   * 都视该文档为已不存在），并排入一个高优先级的清理任务来删除其向量。
   * 物理清理由索引 worker 重试直至成功；后台嵌入
   * 不可能让该文档复活。
   */
  removeDocuments: async function (workspace, removals = [], userId = null) {
    if (removals.length === 0) return;
    const { DocumentIndexJob } = require("./documentIndexJob");

    let queuedPurge = false;
    for (const path of removals) {
      const removed = await writeTransaction(async (tx) => {
        // 同一路径可能有多条记录（修复前重复添加留下的），全部移除。
        const existing = await tx.workspace_documents.findMany({
          where: { docpath: path, workspaceId: workspace.id },
        });
        await DocumentIndexJob.cancelActiveFor(
          workspace.id,
          path,
          tx,
          existing.map((document) => document.docId)
        );
        for (const document of existing) {
          await tx.workspace_documents.delete({ where: { id: document.id } });
          await DocumentIndexJob.enqueuePurge(
            {
              workspaceId: workspace.id,
              docpath: path,
              targetDocId: document.docId,
              createdBy: userId,
            },
            tx
          );
        }
        return existing.length;
      });
      if (removed > 0) queuedPurge = true;
    }
    if (queuedPurge)
      require("../utils/DocumentIndexWorker")
        .DocumentIndexWorker.instance()
        .wake();

    await EventLogs.logEvent(
      "workspace_documents_removed",
      {
        workspaceName: workspace?.name || "Unknown Workspace",
        numberOfDocuments: removals.length,
      },
      userId
    );
    return true;
  },

  count: async function (clause = {}, limit = null) {
    try {
      const count = await prisma.workspace_documents.count({
        where: clause,
        ...(limit !== null ? { take: limit } : {}),
      });
      return count;
    } catch (error) {
      console.error("FAILED TO COUNT DOCUMENTS.", error.message);
      return 0;
    }
  },
  update: async function (id = null, data = {}) {
    if (!id) throw new Error("No workspace document id provided for update");

    const validKeys = Object.keys(data).filter((key) =>
      this.writable.includes(key)
    );
    if (validKeys.length === 0)
      return { document: { id }, message: "No valid fields to update!" };

    try {
      const document = await prisma.workspace_documents.update({
        where: { id },
        data,
      });
      return { document, message: null };
    } catch (error) {
      console.error(error.message);
      return { document: null, message: error.message };
    }
  },
  _updateAll: async function (clause = {}, data = {}) {
    try {
      await prisma.workspace_documents.updateMany({
        where: clause,
        data,
      });
      return true;
    } catch (error) {
      console.error(error.message);
      return false;
    }
  },
  content: async function (docId) {
    if (!docId) throw new Error("No workspace docId provided!");
    const document = await this.get({ docId: String(docId) });
    if (!document) throw new Error(`Could not find a document by id ${docId}`);

    const { fileData } = require("../utils/files");
    const data = await fileData(document.docpath);
    return { title: data.title, content: data.pageContent };
  },
  contentByDocPath: async function (docPath) {
    const { fileData } = require("../utils/files");
    const data = await fileData(docPath);
    return { title: data.title, content: data.pageContent };
  },

  // Some data sources have encoded params in them we don't want to log - so strip those details.
  _stripSource: function (sourceString, type) {
    if (["confluence", "github"].includes(type)) {
      const _src = new URL(sourceString);
      _src.search = ""; // remove all search params that are encoded for resync.
      return _src.toString();
    }

    return sourceString;
  },

  /**
   * Functions for the backend API endpoints - not to be used by the frontend or elsewhere.
   * @namespace api
   */
  api: {
    /**
     * Process document uploads from the API and upsert them into the database. This
     * functionality should only be used by the backend /v1/documents/upload endpoints for post-upload embedding.
     * Every document is attempted so one failure cannot block the rest.
     * @param {string} wsSlugs - The slugs of the workspaces to embed the documents into, will be comma-separated list of workspace slugs
     * @param {string|string[]} docLocations - The location/path of each document that was uploaded
     * @returns {Promise<{success: boolean, partial: boolean, error: string|null}>} - `partial` is true when some documents were embedded and others were not
     */
    uploadToWorkspace: async function (wsSlugs = "", docLocations = []) {
      const locations = (
        Array.isArray(docLocations) ? docLocations : [docLocations]
      ).filter(Boolean);
      if (locations.length === 0)
        return {
          success: false,
          partial: false,
          error: "No document location provided for embedding.",
        };

      const slugs = wsSlugs
        .split(",")
        .map((slug) => String(slug)?.trim()?.toLowerCase());
      if (slugs.length === 0)
        return {
          success: false,
          partial: false,
          error: `No workspaces provided got: ${wsSlugs}`,
        };

      const { Workspace } = require("./workspace");
      const workspaces = await Workspace.where({ slug: { in: slugs } });
      if (workspaces.length === 0)
        return {
          success: false,
          partial: false,
          error: `No valid workspaces found for slugs: ${slugs.join(", ")}`,
        };

      // 嵌入在后台索引 worker 中逐个文档运行
      // （第一次嵌入会填充向量缓存，使后续嵌入成本很低）。
      const { enqueueEmbeds } = require("../utils/DocumentIndexWorker");
      const jobs = [];
      for (const workspace of workspaces)
        jobs.push(...(await enqueueEmbeds(workspace, locations)).jobs);

      return { success: true, partial: false, error: null, jobs };
    },
  },
};

module.exports = { Document };
