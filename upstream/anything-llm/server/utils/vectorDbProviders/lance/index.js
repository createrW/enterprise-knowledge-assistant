const lancedb = require("@lancedb/lancedb");
const { toChunks, getEmbeddingEngineSelection } = require("../../helpers");
const { TextSplitter } = require("../../TextSplitter");
const { SystemSettings } = require("../../../models/systemSettings");
const { storeVectorResult, cachedVectorInformation } = require("../../files");
const { v4: uuidv4 } = require("uuid");
const { sourceIdentifier } = require("../../chats");
const { NativeEmbeddingReranker } = require("../../EmbeddingRerankers/native");
const { VectorDatabase } = require("../base");
const {
  withNamespaceLock,
} = require("../../DocumentIndexWorker/namespaceLock");
const path = require("path");
const {
  AGENT_MEMORY_DOC_PREFIX,
  isAgentMemoryDocId,
} = require("../../helpers/agentMemory");

/** LanceDB 表首次创建之后新增的 chunk 列，及其 SQL 类型。 */
const CHUNK_COLUMNS = {
  docId: "string",
  page: "double",
  chunkStart: "double",
  chunkEnd: "double",
};

/** 调用方已放弃本次写入时（例如索引尝试超时）抛出错误。 */
function throwIfAborted(signal = null) {
  if (signal?.aborted) throw new Error("Embedding attempt was aborted.");
}

/** 索引任务被要求停止（其文档已被移除）。 */
class EmbeddingStoppedError extends Error {
  constructor() {
    super("Embedding stopped: the document was removed.");
    this.name = "EmbeddingStoppedError";
  }
}

/**
 * 每批嵌入之前与每次写入之前调用：尝试已超时则抛错；
 * 任务已被取消则抛出 EmbeddingStoppedError，后续批次不再调用嵌入服务。
 * @param {AbortSignal|null} signal
 * @param {(() => Promise<boolean>)|null} shouldStop
 */
async function throwIfStopped(signal = null, shouldStop = null) {
  throwIfAborted(signal);
  if (shouldStop && (await shouldStop())) throw new EmbeddingStoppedError();
}

function embedBatchSize() {
  const value = Number(process.env.DOCUMENT_INDEX_EMBED_BATCH_SIZE);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 100;
}

/**
 * LancedDB Client connection object
 * @typedef {import('@lancedb/lancedb').Connection} LanceClient
 */

class LanceDb extends VectorDatabase {
  /** @type {import('@lancedb/lancedb').Connection|null} */
  static #connection = null;
  static #tableCache = new Map();
  static #schemaMetaCache = new Map();

  static invalidateNamespace(namespace = null) {
    if (!namespace) return;
    LanceDb.#tableCache.delete(namespace);
    LanceDb.#schemaMetaCache.delete(namespace);
  }

  constructor() {
    super();
  }

  get uri() {
    const basePath = !!process.env.STORAGE_DIR
      ? process.env.STORAGE_DIR
      : path.resolve(__dirname, "../../../storage");
    return path.resolve(basePath, "lancedb");
  }

  get name() {
    return "LanceDb";
  }

  /** @returns {Promise<{client: LanceClient}>} */
  async connect() {
    if (!LanceDb.#connection)
      LanceDb.#connection = await lancedb.connect(this.uri);
    return { client: LanceDb.#connection };
  }

  async #openTable(client, namespace) {
    if (client === LanceDb.#connection && LanceDb.#tableCache.has(namespace)) {
      return LanceDb.#tableCache.get(namespace);
    }
    const table = await client.openTable(namespace);
    if (client === LanceDb.#connection && table) {
      LanceDb.#tableCache.set(namespace, table);
    }
    return table;
  }

  async #getNamespaceMeta(client, collection, namespace) {
    if (
      client === LanceDb.#connection &&
      LanceDb.#schemaMetaCache.has(namespace)
    ) {
      return LanceDb.#schemaMetaCache.get(namespace);
    }
    const hasDocIdColumn = await this.hasDocIdColumn(collection);
    const hasNullDocId = hasDocIdColumn
      ? (await collection.countRows("docId IS NULL")) > 0
      : false;
    const rowCount = (await collection.countRows()) || 0;
    const meta = { hasDocIdColumn, hasNullDocId, rowCount };
    if (client === LanceDb.#connection) {
      LanceDb.#schemaMetaCache.set(namespace, meta);
    }
    return meta;
  }

  /**
   * Converts a cosine distance ([0, 2]: 0 identical, 1 orthogonal, 2 opposite)
   * to a similarity score in [0, 1]. Distances at or past orthogonal floor at 0
   * so unrelated chunks can never clear a similarity threshold.
   * @param {number|null} distance - Cosine distance from the vector search.
   * @returns {number} Similarity score in [0, 1].
   */
  distanceToSimilarity(distance = null) {
    if (distance === null || typeof distance !== "number") return 0.0;
    if (distance >= 1.0) return 0;
    if (distance < 0) return 1 - Math.abs(distance);
    return 1 - distance;
  }

  async heartbeat() {
    await this.connect();
    return { heartbeat: Number(new Date()) };
  }

  async tables() {
    const { client } = await this.connect();
    return await client.tableNames();
  }

  async totalVectors() {
    const { client } = await this.connect();
    const tables = await client.tableNames();
    let count = 0;
    for (const tableName of tables) {
      const table = await client.openTable(tableName);
      count += await table.countRows();
    }
    return count;
  }

  async namespaceCount(_namespace = null) {
    if (!_namespace) return 0;
    const { client } = await this.connect();
    if (LanceDb.#schemaMetaCache.has(_namespace)) {
      return LanceDb.#schemaMetaCache.get(_namespace).rowCount;
    }
    const exists = await this.namespaceExists(client, _namespace);
    if (!exists) return 0;

    const table = await this.#openTable(client, _namespace);
    const meta = await this.#getNamespaceMeta(client, table, _namespace);
    return meta.rowCount;
  }

  /**
   * Performs a SimilaritySearch + Reranking on a namespace.
   * @param {Object} params - The parameters for the rerankedSimilarityResponse.
   * @param {Object} params.client - The vectorDB client.
   * @param {string} params.namespace - The namespace to search in.
   * @param {string} params.query - The query to search for (plain text).
   * @param {number[]} params.queryVector - The vector of the query.
   * @param {number} params.similarityThreshold - The threshold for similarity.
   * @param {number} params.topN - the number of results to return from this process.
   * @param {string[]} params.filterIdentifiers - The identifiers of the documents to filter out.
   * @returns
   */
  /**
   * 将搜索限制在工作区的活动文档内（其 workspace_documents 记录）。
   * 已移除或已被替换文档的 chunk 在清理任务运行之前可能仍留在表中；
   * 它们绝不会被返回。
   * 所有 chunk 都带 docId 的表，在向量搜索内部做预过滤。
   * 仍含有 chunk 尚未携带 docId 时写入的 chunk 的表，回退为
   * 通过 document_vectors 映射过滤结果（多取一些结果，
   * 以保证最多返回 topN 条）。
   * @param {import('@lancedb/lancedb').Table} collection
   * @param {string} namespace - 工作区 slug
   * @param {Set<string>|null} [activeDocIds] - 可选已预取的活动文档 docId 集合
   * @param {{hasDocIdColumn: boolean, hasNullDocId: boolean, rowCount: number}|null} [meta]
   * @returns {Promise<{empty: boolean, where?: string|null, keep?: (item: object) => boolean, overfetch?: number}>}
   */
  async activeDocumentFilter(
    collection,
    namespace,
    activeDocIds = null,
    meta = null
  ) {
    const { measureChatStage } = require("../../observability/metrics");
    return measureChatStage("active_doc_filter", async () => {
      const docIds =
        activeDocIds instanceof Set
          ? activeDocIds
          : await require("../../helpers/chat/sources").activeDocIdsForNamespace(
              namespace
            );
      // 没有 docId 列的表是在记忆标记之前写入的，其中不可能有记忆行。
      const { client } = await this.connect();
      const nsMeta =
        meta ?? (await this.#getNamespaceMeta(client, collection, namespace));
      const hasColumn = nsMeta.hasDocIdColumn;
      if (!hasColumn && docIds.size === 0) return { empty: true };

      // Agent 记忆没有文档登记记录，靠 docId 前缀识别（U4）。
      const memoryClause = `docId LIKE '${AGENT_MEMORY_DOC_PREFIX}%'`;
      if (hasColumn && !nsMeta.hasNullDocId) {
        const clauses = [memoryClause];
        if (docIds.size > 0) {
          const list = [...docIds]
            .map((id) => `'${String(id).replace(/'/g, "''")}'`)
            .join(",");
          clauses.unshift(`docId IN (${list})`);
        }
        return {
          empty: false,
          where: clauses.join(" OR "),
          keep: () => true,
          overfetch: 1,
        };
      }

      const { DocumentVectors } = require("../../../models/vectors");
      const activeVectorIds = new Set(
        docIds.size === 0
          ? []
          : (await DocumentVectors.where({ docId: { in: [...docIds] } })).map(
              (record) => record.vectorId
            )
      );
      return {
        empty: false,
        where: null,
        keep: (item) =>
          isAgentMemoryDocId(item.docId) ||
          (item.docId ? docIds.has(item.docId) : activeVectorIds.has(item.id)),
        overfetch: 4,
      };
    });
  }

  async rerankedSimilarityResponse({
    client,
    namespace,
    query,
    queryVector,
    topN = 4,
    similarityThreshold = 0.25,
    filterIdentifiers = [],
    activeDocIds = null,
  }) {
    const collection = await this.#openTable(client, namespace);
    const meta = await this.#getNamespaceMeta(client, collection, namespace);
    const totalEmbeddings = meta.rowCount;
    const result = {
      contextTexts: [],
      sourceDocuments: [],
      scores: [],
    };
    const active = await this.activeDocumentFilter(
      collection,
      namespace,
      activeDocIds,
      meta
    );
    if (active.empty) return result;

    /**
     * For reranking, we want to work with a larger number of results than the topN.
     * This is because the reranker can only rerank the results it it given and we dont auto-expand the results.
     * We want to give the reranker a larger number of results to work with.
     *
     * However, we cannot make this boundless as reranking is expensive and time consuming.
     * So we fetch 10% of the namespace, at least 10 and at least topN (so rerank mode can return
     * as many chunks as plain search), but never more than 50.
     * This is a good balance between the number of results to rerank and the cost of reranking
     * and ensures workspaces with 10K embeddings will still rerank within a reasonable timeframe on base level hardware.
     *
     * Benchmarks:
     * On Intel Mac: 2.6 GHz 6-Core Intel Core i7 - 20 docs reranked in ~5.2 sec
     */
    const searchLimit = Math.min(
      50,
      Math.max(10, topN, Math.ceil(totalEmbeddings * 0.1))
    );
    const { measureChatStage } = require("../../observability/metrics");
    let search = collection
      .vectorSearch(queryVector)
      .distanceType("cosine")
      .limit(searchLimit * active.overfetch);
    if (active.where) search = search.where(active.where);
    const vectorSearchResults = (
      await measureChatStage("lancedb_search", () => search.toArray())
    )
      .filter(active.keep)
      .slice(0, searchLimit);

    // Drop pinned and below-threshold chunks first so they cannot take the reranker's topK slots.
    const eligibleResults = vectorSearchResults.filter((item) => {
      if (this.distanceToSimilarity(item._distance) < similarityThreshold)
        return false;
      if (filterIdentifiers.includes(sourceIdentifier(item))) {
        this.logger(
          "A source was filtered from context as it's parent document is pinned."
        );
        return false;
      }
      return true;
    });
    if (eligibleResults.length === 0) return result;

    const reranker = new NativeEmbeddingReranker();
    await reranker
      .rerank(query, eligibleResults, { topK: topN })
      .then((rerankResults) => {
        rerankResults.forEach((item) => {
          const { vector: _, ...rest } = item;
          const score =
            item?.rerank_score || this.distanceToSimilarity(item._distance);

          result.contextTexts.push(rest.text);
          result.sourceDocuments.push({
            ...rest,
            score,
          });
          result.scores.push(score);
        });
      })
      .catch((e) => {
        this.logger(e);
        this.logger("rerankedSimilarityResponse", e.message);
      });

    return result;
  }

  /**
   * Performs a SimilaritySearch on a give LanceDB namespace.
   * @param {Object} params
   * @param {LanceClient} params.client
   * @param {string} params.namespace
   * @param {number[]} params.queryVector
   * @param {number} params.similarityThreshold
   * @param {number} params.topN
   * @param {string[]} params.filterIdentifiers
   * @returns
   */
  async similarityResponse({
    client,
    namespace,
    queryVector,
    similarityThreshold = 0.25,
    topN = 4,
    filterIdentifiers = [],
    activeDocIds = null,
  }) {
    const collection = await this.#openTable(client, namespace);
    const meta = await this.#getNamespaceMeta(client, collection, namespace);
    const result = {
      contextTexts: [],
      sourceDocuments: [],
      scores: [],
    };
    const active = await this.activeDocumentFilter(
      collection,
      namespace,
      activeDocIds,
      meta
    );
    if (active.empty) return result;

    const { measureChatStage } = require("../../observability/metrics");
    let search = collection
      .vectorSearch(queryVector)
      .distanceType("cosine")
      .limit(topN * active.overfetch);
    if (active.where) search = search.where(active.where);
    const response = (
      await measureChatStage("lancedb_search", () => search.toArray())
    )
      .filter(active.keep)
      .slice(0, topN);

    response.forEach((item) => {
      if (this.distanceToSimilarity(item._distance) < similarityThreshold)
        return;
      const { vector: _, ...rest } = item;
      if (filterIdentifiers.includes(sourceIdentifier(rest))) {
        this.logger(
          "A source was filtered from context as it's parent document is pinned."
        );
        return;
      }

      result.contextTexts.push(rest.text);
      result.sourceDocuments.push({
        ...rest,
        score: this.distanceToSimilarity(item._distance),
      });
      result.scores.push(this.distanceToSimilarity(item._distance));
    });

    return result;
  }

  /**
   *
   * @param {LanceClient} client
   * @param {string} namespace
   * @returns
   */
  async namespace(client, namespace = null) {
    if (!namespace) throw new Error("No namespace value provided.");
    const collection = await client.openTable(namespace).catch(() => false);
    if (!collection) return null;

    return {
      ...collection,
    };
  }

  /**
   *
   * @param {LanceClient} client
   * @param {number[]} data
   * @param {string} namespace
   * @returns
   */
  async updateOrCreateCollection(client, data = [], namespace) {
    if (data.some((record) => !record.vector?.length))
      throw new Error(
        "Embedder returned an empty vector for one or more chunks. Check your embedding provider and model, then try again."
      );

    return withNamespaceLock(namespace, async () => {
      const hasNamespace = await this.hasNamespace(namespace);
      if (hasNamespace) {
        const collection = await this.#openTable(client, namespace);
        await this.ensureChunkColumns(collection);
        await collection.add(data);
        LanceDb.invalidateNamespace(namespace);
        return true;
      }

      // 列类型由最前面的若干行推断，而没有任何值的列无法推断：
      // 缺失的 chunk 列随后再补加。
      const collection = await client.createTable(namespace, data);
      await this.ensureChunkColumns(collection);
      LanceDb.invalidateNamespace(namespace);
      return true;
    });
  }

  /**
   * 为表补齐所有 chunk 列（docId、page、chunkStart、chunkEnd）中
   * 尚不存在的列：即列出现之前写入的表，或最前面的若干行没有该列的值的表。
   * 已有的行取值为 NULL。
   * @param {import('@lancedb/lancedb').Table} collection
   */
  async ensureChunkColumns(collection) {
    const schema = await collection.schema();
    const present = new Set(schema.fields.map((field) => field.name));
    const missing = Object.entries(CHUNK_COLUMNS).filter(
      ([name]) => !present.has(name)
    );
    if (missing.length === 0) return;
    await collection.addColumns(
      missing.map(([name, type]) => ({
        name,
        valueSql: `CAST(NULL AS ${type})`,
      }))
    );
  }

  async hasDocIdColumn(collection) {
    const schema = await collection.schema();
    return schema.fields.some((field) => field.name === "docId");
  }

  async hasNamespace(namespace = null) {
    if (!namespace) return false;
    const { client } = await this.connect();
    const exists = await this.namespaceExists(client, namespace);
    return exists;
  }

  /**
   *
   * @param {LanceClient} client
   * @param {string} namespace
   * @returns
   */
  async namespaceExists(client, namespace = null) {
    if (!namespace) throw new Error("No namespace value provided.");
    if (client === LanceDb.#connection && LanceDb.#tableCache.has(namespace)) {
      return true;
    }
    const collections = await client.tableNames();
    return collections.includes(namespace);
  }

  /**
   *
   * @param {LanceClient} client
   * @param {string} namespace
   * @returns
   */
  async deleteVectorsInNamespace(client, namespace = null) {
    await withNamespaceLock(namespace, async () => {
      await client.dropTable(namespace);
      LanceDb.invalidateNamespace(namespace);
    });
    return true;
  }

  async deleteDocumentFromNamespace(namespace, docId) {
    const { client } = await this.connect();
    const exists = await this.namespaceExists(client, namespace);
    if (!exists) {
      this.logger(
        `deleteDocumentFromNamespace - namespace ${namespace} does not exist.`
      );
      return;
    }

    const { DocumentVectors } = require("../../../models/vectors");
    return withNamespaceLock(namespace, async () => {
      const table = await this.#openTable(client, namespace);
      const vectorIds = (await DocumentVectors.where({ docId })).map(
        (record) => record.vectorId
      );

      if (vectorIds.length > 0)
        await table.delete(
          `id IN (${vectorIds.map((v) => `'${v}'`).join(",")})`
        );
      // 同时也能捕获被中断的嵌入所写入的 chunk，
      // 这些嵌入尚未来得及记录其 document_vectors 行。
      if (await this.hasDocIdColumn(table))
        await table.delete(`docId = '${String(docId).replace(/'/g, "''")}'`);
      LanceDb.invalidateNamespace(namespace);
      return true;
    });
  }

  async addDocumentToNamespace(
    namespace,
    documentData = {},
    fullFilePath = null,
    skipCache = false,
    { signal = null, pageOffsets = null, shouldStop = null } = {}
  ) {
    const { DocumentVectors } = require("../../../models/vectors");
    try {
      // 页码映射和原件路径描述的是整个文档，
      // 它们不是 chunk 列。
      const {
        pageContent,
        docId,
        pageOffsets: documentPageOffsets = null,
        originalPath: _originalPath,
        ...metadata
      } = documentData;
      if (!pageContent || pageContent.length == 0) return false;

      this.logger("Adding new vectorized document into namespace", namespace);
      if (!skipCache) {
        const cacheResult = await cachedVectorInformation(fullFilePath);
        if (cacheResult.exists) {
          const { client } = await this.connect();
          const { chunks } = cacheResult;
          const documentVectors = [];
          const submissions = [];

          for (const chunk of chunks) {
            chunk.forEach((chunk) => {
              const id = uuidv4();
              const { id: _id, ...metadata } = chunk.metadata;
              documentVectors.push({ docId, vectorId: id });
              submissions.push({
                id: id,
                vector: chunk.values,
                ...metadata,
                docId,
              });
            });
          }

          await throwIfStopped(signal, shouldStop);
          await this.updateOrCreateCollection(client, submissions, namespace);
          throwIfAborted(signal);
          await DocumentVectors.bulkInsert(documentVectors);
          return { vectorized: true, error: null };
        }
      }

      // If we are here then we are going to embed and store a novel document.
      // We have to do this manually as opposed to using LangChains `xyz.fromDocuments`
      // because we then cannot atomically control our namespace to granularly find/remove documents
      // from vectordb.
      const EmbedderEngine = getEmbeddingEngineSelection();
      const textSplitter = new TextSplitter({
        chunkSize: TextSplitter.determineMaxChunkSize(
          await SystemSettings.getValueOrFallback({
            label: "text_splitter_chunk_size",
          }),
          EmbedderEngine?.embeddingMaxChunkLength
        ),
        chunkOverlap: await SystemSettings.getValueOrFallback(
          { label: "text_splitter_chunk_overlap" },
          20
        ),
        chunkHeaderMeta: TextSplitter.buildHeaderMeta(metadata),
        chunkPrefix: EmbedderEngine?.embeddingPrefix,
      });
      const chunks = await textSplitter.splitTextWithOffsets(pageContent);
      const textChunks = chunks.map((chunk) => chunk.text);
      const pages = pageOffsets ?? documentPageOffsets;

      this.logger("Snippets created from document:", textChunks.length);
      const documentVectors = [];
      const vectors = [];
      const submissions = [];
      // 分批嵌入，每批之前检查超时与取消：文档被移除后不再继续调用嵌入服务。
      const vectorValues = [];
      const batchSize = embedBatchSize();
      for (let start = 0; start < textChunks.length; start += batchSize) {
        await throwIfStopped(signal, shouldStop);
        const batch = textChunks.slice(start, start + batchSize);
        const embedded = await EmbedderEngine.embedChunks(batch);
        // 向量与文本按下标对应，数量不一致说明嵌入服务返回异常，不能错位写入。
        if (!Array.isArray(embedded) || embedded.length !== batch.length)
          throw new Error(
            "Could not embed document chunks! This document will not be recorded."
          );
        vectorValues.push(...embedded);
      }

      if (!!vectorValues && vectorValues.length > 0) {
        for (const [i, vector] of vectorValues.entries()) {
          const vectorRecord = {
            id: uuidv4(),
            values: vector,
            // [DO NOT REMOVE]
            // LangChain will be unable to find your text if you embed manually and dont include the `text` key.
            // https://github.com/hwchase17/langchainjs/blob/2def486af734c0ca87285a48f1a04c057ab74bdf/langchain/src/vectorstores/pinecone.ts#L64
            metadata: {
              ...metadata,
              ...TextSplitter.chunkLocation(chunks[i], pages),
              text: textChunks[i],
            },
          };

          vectors.push(vectorRecord);
          submissions.push({
            ...vectorRecord.metadata,
            id: vectorRecord.id,
            vector: vectorRecord.values,
            docId,
          });
          documentVectors.push({ docId, vectorId: vectorRecord.id });
        }
      } else {
        throw new Error(
          "Could not embed document chunks! This document will not be recorded."
        );
      }

      if (vectors.length > 0) {
        const chunks = [];
        for (const chunk of toChunks(vectors, 500)) chunks.push(chunk);

        this.logger("Inserting vectorized chunks into LanceDB collection.");
        const { client } = await this.connect();
        await throwIfStopped(signal, shouldStop);
        await this.updateOrCreateCollection(client, submissions, namespace);
        // 向量缓存里有文档正文：任务已被取消时不写（已写入的向量由调用方清理）。
        await throwIfStopped(signal, shouldStop);
        await storeVectorResult(chunks, fullFilePath);
      }

      throwIfAborted(signal);
      await DocumentVectors.bulkInsert(documentVectors);
      return { vectorized: true, error: null };
    } catch (e) {
      this.logger("addDocumentToNamespace", e.message);
      if (e instanceof EmbeddingStoppedError)
        return { vectorized: false, error: e.message, cancelled: true };
      // errorStatus 透传嵌入器异常上的 HTTP 状态码（新增字段，其余调用方
      // 解构 {vectorized, error} 时会照常忽略它）：models/documents.js 据此
      // 分类瞬时与永久失败，不这样做的话状态码会在这里被 e.message 拍扁成
      // 纯文本，分类函数就拿不到任何可用信号。
      return { vectorized: false, error: e.message, errorStatus: e.status };
    }
  }

  /**
   * 检索的指标与追踪（KTD6、KTD7）：耗时与返回条数按模式（vector、rerank）统计，
   * 检索在一个子 span 中执行，其中的向量化请求以它为父级。
   */
  async performSimilaritySearch(params = {}) {
    const { recordRetrieval } = require("../../observability/metrics");
    const { withSpan } = require("../../observability/tracing");
    const mode = params.rerank ? "rerank" : "vector";
    const startedAt = process.hrtime.bigint();
    return withSpan(
      "retrieval",
      { "ckb.retrieval.mode": mode },
      async (span) => {
        const result = await this.#performSimilaritySearch(params);
        const results = Array.isArray(result?.sources)
          ? result.sources.length
          : 0;
        span?.setAttribute("ckb.retrieval.results", results);
        recordRetrieval({
          mode,
          durationSeconds: Number(process.hrtime.bigint() - startedAt) / 1e9,
          results,
        });
        return result;
      }
    );
  }

  async #performSimilaritySearch({
    namespace = null,
    input = "",
    LLMConnector = null,
    similarityThreshold = 0.25,
    topN = 4,
    filterIdentifiers = [],
    rerank = false,
    activeDocIds = null,
  }) {
    if (!namespace || !input || !LLMConnector)
      throw new Error("Invalid request to performSimilaritySearch.");

    const { client } = await this.connect();
    if (!(await this.namespaceExists(client, namespace))) {
      return {
        contextTexts: [],
        sources: [],
        message: "Invalid query - no documents found for workspace!",
      };
    }

    const { measureChatStage } = require("../../observability/metrics");
    const queryVector = await measureChatStage("embedding", () =>
      LLMConnector.embedTextInput(input)
    );
    const result = rerank
      ? await this.rerankedSimilarityResponse({
          client,
          namespace,
          query: input,
          queryVector,
          similarityThreshold,
          topN,
          filterIdentifiers,
          activeDocIds,
        })
      : await this.similarityResponse({
          client,
          namespace,
          queryVector,
          similarityThreshold,
          topN,
          filterIdentifiers,
          activeDocIds,
        });

    const { contextTexts, sourceDocuments } = result;
    const sources = sourceDocuments.map((metadata, i) => {
      return { metadata: { ...metadata, text: contextTexts[i] } };
    });
    return {
      contextTexts,
      sources: this.curateSources(sources),
      message: false,
    };
  }

  async "namespace-stats"(reqBody = {}) {
    const { namespace = null } = reqBody;
    if (!namespace) throw new Error("namespace required");
    const { client } = await this.connect();
    if (!(await this.namespaceExists(client, namespace)))
      throw new Error("Namespace by that name does not exist.");
    const stats = await this.namespace(client, namespace);
    return stats
      ? stats
      : { message: "No stats were able to be fetched from DB for namespace" };
  }

  async "delete-namespace"(reqBody = {}) {
    const { namespace = null } = reqBody;
    const { client } = await this.connect();
    if (!(await this.namespaceExists(client, namespace)))
      throw new Error("Namespace by that name does not exist.");

    await this.deleteVectorsInNamespace(client, namespace);
    return {
      message: `Namespace ${namespace} was deleted.`,
    };
  }

  async reset() {
    const { client } = await this.connect();
    LanceDb.#connection = null;
    LanceDb.#tableCache.clear();
    LanceDb.#schemaMetaCache.clear();
    const fs = require("fs");
    fs.rm(`${client.uri}`, { recursive: true }, () => null);
    return { reset: true };
  }

  curateSources(sources = []) {
    const { presentSource } = require("../../helpers/chat/sources");
    const documents = [];
    for (const source of sources) {
      const { text, vector: _v, _distance: _d, ...rest } = source;
      const metadata = rest.hasOwnProperty("metadata") ? rest.metadata : rest;
      if (Object.keys(metadata).length > 0) {
        documents.push(
          presentSource({
            ...metadata,
            ...(text ? { text } : {}),
          })
        );
      }
    }

    return documents;
  }
}

module.exports.LanceDb = LanceDb;
