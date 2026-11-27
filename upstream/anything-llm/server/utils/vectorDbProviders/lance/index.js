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

/** Throw if the caller gave up on this write (e.g. an index attempt timed out). */
/** Chunk columns added after LanceDB tables were first created, with their SQL type. */
const CHUNK_COLUMNS = {
  docId: "string",
  page: "double",
  chunkStart: "double",
  chunkEnd: "double",
};

function throwIfAborted(signal = null) {
  if (signal?.aborted) throw new Error("Embedding attempt was aborted.");
}

/**
 * LancedDB Client connection object
 * @typedef {import('@lancedb/lancedb').Connection} LanceClient
 */

class LanceDb extends VectorDatabase {
  /** @type {import('@lancedb/lancedb').Connection|null} */
  static #connection = null;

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
    const { client } = await this.connect();
    const exists = await this.namespaceExists(client, _namespace);
    if (!exists) return 0;

    const table = await client.openTable(_namespace);
    return (await table.countRows()) || 0;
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
   * Restrict a search to the workspace's active documents (its workspace_documents
   * records). Chunks of removed or replaced documents may stay in the table until
   * their purge job has run; they are never returned.
   * Tables whose chunks all carry a docId are prefiltered inside the vector search.
   * Tables that still hold chunks written before chunks carried a docId fall back
   * to filtering results through the document_vectors mapping (over-fetching to
   * keep up to topN results).
   * @param {import('@lancedb/lancedb').Table} collection
   * @param {string} namespace - workspace slug
   * @returns {Promise<{empty: boolean, where?: string|null, keep?: (item: object) => boolean, overfetch?: number}>}
   */
  async activeDocumentFilter(collection, namespace) {
    const { activeDocIdsForNamespace } = require("../../helpers/chat/sources");
    const docIds = await activeDocIdsForNamespace(namespace);
    if (docIds.size === 0) return { empty: true };

    const hasColumn = await this.hasDocIdColumn(collection);
    if (hasColumn && (await collection.countRows("docId IS NULL")) === 0) {
      const list = [...docIds]
        .map((id) => `'${String(id).replace(/'/g, "''")}'`)
        .join(",");
      return {
        empty: false,
        where: `docId IN (${list})`,
        keep: () => true,
        overfetch: 1,
      };
    }

    const { DocumentVectors } = require("../../../models/vectors");
    const activeVectorIds = new Set(
      (await DocumentVectors.where({ docId: { in: [...docIds] } })).map(
        (record) => record.vectorId
      )
    );
    return {
      empty: false,
      where: null,
      keep: (item) =>
        item.docId ? docIds.has(item.docId) : activeVectorIds.has(item.id),
      overfetch: 4,
    };
  }

  async rerankedSimilarityResponse({
    client,
    namespace,
    query,
    queryVector,
    topN = 4,
    similarityThreshold = 0.25,
    filterIdentifiers = [],
  }) {
    const collection = await client.openTable(namespace);
    const totalEmbeddings = await this.namespaceCount(namespace);
    const result = {
      contextTexts: [],
      sourceDocuments: [],
      scores: [],
    };
    const active = await this.activeDocumentFilter(collection, namespace);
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
    let search = collection
      .vectorSearch(queryVector)
      .distanceType("cosine")
      .limit(searchLimit * active.overfetch);
    if (active.where) search = search.where(active.where);
    const vectorSearchResults = (await search.toArray())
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
  }) {
    const collection = await client.openTable(namespace);
    const result = {
      contextTexts: [],
      sourceDocuments: [],
      scores: [],
    };
    const active = await this.activeDocumentFilter(collection, namespace);
    if (active.empty) return result;

    let search = collection
      .vectorSearch(queryVector)
      .distanceType("cosine")
      .limit(topN * active.overfetch);
    if (active.where) search = search.where(active.where);
    const response = (await search.toArray())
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
        const collection = await client.openTable(namespace);
        await this.ensureChunkColumns(collection);
        await collection.add(data);
        return true;
      }

      // Column types are inferred from the first rows, and a column without any
      // value cannot be inferred: absent chunk columns are added afterwards.
      const collection = await client.createTable(namespace, data);
      await this.ensureChunkColumns(collection);
      return true;
    });
  }

  /**
   * Give a table every chunk column (docId, page, chunkStart, chunkEnd) it does
   * not have yet: tables written before a column existed, or whose first rows had
   * no value for it. Existing rows get NULL.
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
    await withNamespaceLock(namespace, () => client.dropTable(namespace));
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
      const table = await client.openTable(namespace);
      const vectorIds = (await DocumentVectors.where({ docId })).map(
        (record) => record.vectorId
      );

      if (vectorIds.length > 0)
        await table.delete(
          `id IN (${vectorIds.map((v) => `'${v}'`).join(",")})`
        );
      // Also catches chunks written by an interrupted embed that never got as far
      // as recording their document_vectors rows.
      if (await this.hasDocIdColumn(table))
        await table.delete(`docId = '${String(docId).replace(/'/g, "''")}'`);
      return true;
    });
  }

  async addDocumentToNamespace(
    namespace,
    documentData = {},
    fullFilePath = null,
    skipCache = false,
    { signal = null, pageOffsets = null } = {}
  ) {
    const { DocumentVectors } = require("../../../models/vectors");
    try {
      // The page map and the original's path describe the whole document; they
      // are not chunk columns.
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

          throwIfAborted(signal);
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
      const vectorValues = await EmbedderEngine.embedChunks(textChunks);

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
        throwIfAborted(signal);
        await this.updateOrCreateCollection(client, submissions, namespace);
        await storeVectorResult(chunks, fullFilePath);
      }

      throwIfAborted(signal);
      await DocumentVectors.bulkInsert(documentVectors);
      return { vectorized: true, error: null };
    } catch (e) {
      this.logger("addDocumentToNamespace", e.message);
      return { vectorized: false, error: e.message };
    }
  }

  async performSimilaritySearch({
    namespace = null,
    input = "",
    LLMConnector = null,
    similarityThreshold = 0.25,
    topN = 4,
    filterIdentifiers = [],
    rerank = false,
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

    const queryVector = await LLMConnector.embedTextInput(input);
    const result = rerank
      ? await this.rerankedSimilarityResponse({
          client,
          namespace,
          query: input,
          queryVector,
          similarityThreshold,
          topN,
          filterIdentifiers,
        })
      : await this.similarityResponse({
          client,
          namespace,
          queryVector,
          similarityThreshold,
          topN,
          filterIdentifiers,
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
