# Document Update & Deletion Consistency Policy

This document describes how vector search, LLM context assembly, stored citations, and caches evolve after a document is ingested, replaced (updated), removed from a workspace, or deleted globally, and which component owns each step.

## TL;DR

- **SQLite is the source of truth for active documents**: The active documents for a workspace are strictly the current rows in `workspace_documents`.
- **Read-your-delete / replace semantics**: Deletions and replacements commit in SQLite first. Every retrieval, history read, and context backfill filters against active `workspace_documents`, so stale documents immediately stop appearing in answers and citations (becoming tombstones `{docId, title, deleted: true}`). Physical deletion of LanceDB chunks, stored citation bodies, and vector caches is executed asynchronously with bounded retries (eventual consistency).
- **Previously generated assistant reply text is immutable conversation history** and is not rewritten.

## Components

| Component | Responsibility |
|---|---|
| `document_index_jobs` table | Durable SQLite job queue for `embed`, `replace`, and `purge` operations; `targetDocId` is pinned on enqueue |
| `DocumentIndexWorker` | Single-worker execution loop processing embed, replace, and purge jobs with per-attempt hard timeouts and crash recovery on boot |
| `withNamespaceLock` | Per-namespace serialization lock covering all LanceDB writes (append, delete, schema column migration, drop) |
| LanceDB `docId` column | Chunk-level document identifier enabling indexed pre-filtering (`docId IN (...)`) and targeted deletion |
| `utils/helpers/chat/sources.js` | Computes active document sets, converts inactive sources into tombstones, and rewrites persisted citations during `purge` |
| `WorkspaceChats` read paths | Web history, threads, `/v1` history/threads, exports, and prompt backfill all pass through active-document tombstoning |

## Operation Lifecycles

### Document Addition (`embed`)

1. Enqueue an `embed` job and return immediately (deduplicated if an active `embed`/`replace` job already exists for the same workspace + document).
2. Before embedding, the worker clears any leftover chunks and `document_vectors` rows for `targetDocId` from interrupted attempts.
3. Once embedding succeeds, within a **single SQLite transaction**, the worker verifies the job was not cancelled and inserts the `workspace_documents` row. The document becomes searchable immediately.
4. On failure:
   - Transient failures (embedder HTTP 5xx/429, network, attempt timeout) retry with backoff (`10s`, `20s`, `40s`, up to 3 attempts).
   - Missing source files fail immediately without retry.
   - Terminal failures trigger best-effort cleanup of partial chunks for `targetDocId`.
   - Unexpected worker errors re-queue stale `processing` jobs cleanly without requiring a restart.

### Document Replacement (`replace`)

1. Parse the updated file and enqueue a `replace` job (`targetDocId` = new version, `replacesDocId` = old version).
2. Embed the new version into LanceDB. Because the new `docId` is not yet in `workspace_documents`, read-side filtering keeps serving the old version with zero partial cutover.
3. Upon embedding completion, a **single SQLite transaction** verifies the job is still active and the old version still exists, writes the new `workspace_documents` row (inheriting `pinned`), removes the old row, and enqueues a high-priority `purge` job for the old version. Retrieval cuts over atomically to the new version at transaction commit.
4. If the old version was deleted while `replace` was in flight, the transaction aborts the switch so a deleted document can never be resurrected.

### Removal from Workspace & Global Deletion

1. Within a single transaction: cancel queued/in-flight `embed`/`replace` jobs for that path, delete the `workspace_documents` row, and enqueue a high-priority `purge` job.
2. The removed document immediately disappears from search, `fillSourceWindow` backfill, and original downloads (`404`), and historical citations render as tombstones.
3. `purge` physically deletes vectors by both `document_vectors` mapping and `docId`, rewrites persisted chat citations into tombstones, and deletes the vector cache when no workspace references the document path.

## Read-Side Guarantees & Verification

- **Pre-filtered Vector Search**: Tables with non-null `docId` filter inside LanceDB (`docId IN (...) OR docId LIKE 'agent-memory:%'`); legacy tables without `docId` fall back to `document_vectors` filtering with 4× overfetch.
- **Verification**: Covered by `server/__tests__/models/documentIndexJob.test.js`, `server/__tests__/utils/DocumentIndexWorker/index.test.js`, `server/__tests__/models/documents.lifecycle.test.js`, `server/__tests__/utils/vectorDbProviders/lance/index.test.js`, `server/__tests__/utils/helpers/chat/sources.test.js`, `tests/e2e/30-indexing.test.mjs`, `tests/e2e/31-update-delete.test.mjs`, and `tests/e2e/restart-recovery.sh`.
