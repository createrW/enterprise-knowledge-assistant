const prisma = require("../../prisma");
const { safeJsonParse } = require("../../http");

/**
 * Citations stored with past answers outlive the documents they quote. Once a
 * document is no longer active in a workspace (removed, replaced, purged) every
 * citation of it is shown as a tombstone: which document it was, but no text.
 * The workspace_documents table is the source of truth for "active".
 */

/** @param {{docId?: string, title?: string}} source */
function tombstone(source = {}) {
  return {
    docId: source.docId ?? null,
    title: source.title ?? null,
    deleted: true,
  };
}

/**
 * A citation as clients see it: fields describing the stored document (its page
 * map, where its original is kept) are dropped, and a `file://` url keeps only
 * the file name, never a server path.
 * @param {object} source
 * @returns {object}
 */
function presentSource(source) {
  if (!source || typeof source !== "object") return source;
  const {
    pageOffsets: _pageOffsets,
    originalPath: _originalPath,
    ...shown
  } = source;
  if (typeof shown.url === "string" && shown.url.startsWith("file://"))
    shown.url = `file://${shown.url.slice(7).split(/[\\/]/).pop()}`;
  return shown;
}

/**
 * Replace citations of inactive documents with tombstones. Citations recorded
 * before chunks carried a docId cannot be attributed and are left untouched
 * (apart from `presentSource`).
 * @param {object[]} sources
 * @param {Set<string>} activeDocIds
 * @returns {object[]}
 */
function resolveSources(sources = [], activeDocIds = new Set()) {
  if (!Array.isArray(sources)) return [];
  return sources.map((source) => {
    if (!source || typeof source !== "object") return source;
    if (source.deleted) return tombstone(source);
    if (source.docId && !activeDocIds.has(source.docId))
      return tombstone(source);
    return presentSource(source);
  });
}

/**
 * Active document ids per workspace.
 * @param {number[]} workspaceIds
 * @returns {Promise<Map<number, Set<string>>>}
 */
async function activeDocIdsByWorkspace(workspaceIds = []) {
  const ids = [
    ...new Set(workspaceIds.filter((id) => id !== null && id !== undefined)),
  ];
  const byWorkspace = new Map(ids.map((id) => [id, new Set()]));
  if (ids.length === 0) return byWorkspace;
  const documents = await prisma.workspace_documents.findMany({
    where: { workspaceId: { in: ids } },
    select: { workspaceId: true, docId: true },
  });
  for (const { workspaceId, docId } of documents)
    byWorkspace.get(workspaceId)?.add(docId);
  return byWorkspace;
}

/** @returns {Promise<Set<string>>} */
async function activeDocIdsForWorkspace(workspaceId) {
  return (
    (await activeDocIdsByWorkspace([workspaceId])).get(workspaceId) ?? new Set()
  );
}

/**
 * Active document ids of the workspace that owns a vector namespace (its slug).
 * @param {string} namespace
 * @returns {Promise<Set<string>>}
 */
async function activeDocIdsForNamespace(namespace) {
  const workspace = await prisma.workspaces.findUnique({
    where: { slug: String(namespace) },
    select: { documents: { select: { docId: true } } },
  });
  return new Set((workspace?.documents ?? []).map((doc) => doc.docId));
}

/**
 * Return chat rows whose stored `response.sources` have citations of inactive
 * documents replaced by tombstones. Rows are copied, never mutated.
 * @template T
 * @param {T[]} chats - workspace_chats rows (need `workspaceId` and `response`)
 * @returns {Promise<T[]>}
 */
async function withTombstonedSources(chats = []) {
  if (!Array.isArray(chats) || chats.length === 0) return chats;

  // Only chats with citations that can be attributed to a document, or that were
  // stored with file paths, need rewriting; everything else is returned as is.
  const parsed = new Map();
  for (const chat of chats) {
    if (!chat?.response?.includes?.('"sources"')) continue;
    const response = safeJsonParse(chat.response, null);
    if (!Array.isArray(response?.sources)) continue;
    const attributable = response.sources.some(
      (source) => source?.docId || source?.deleted
    );
    if (attributable || chat.response.includes("file://"))
      parsed.set(chat, response);
  }
  if (parsed.size === 0) return chats;

  const active = await activeDocIdsByWorkspace(
    [...parsed.keys()].map((chat) => chat.workspaceId)
  );
  return chats.map((chat) => {
    const response = parsed.get(chat);
    if (!response) return chat;
    const sources = resolveSources(
      response.sources,
      active.get(chat.workspaceId) ?? new Set()
    );
    return { ...chat, response: JSON.stringify({ ...response, sources }) };
  });
}

/**
 * Permanently rewrite stored citations of a document into tombstones, once its
 * vectors are purged.
 * @param {number} workspaceId
 * @param {string} docId
 * @returns {Promise<number>} number of chats rewritten
 */
async function tombstoneStoredSources(workspaceId, docId) {
  if (!docId) return 0;
  const chats = await prisma.workspace_chats.findMany({
    where: {
      workspaceId: Number(workspaceId),
      response: { contains: String(docId) },
    },
    select: { id: true, response: true },
  });
  let rewritten = 0;
  for (const chat of chats) {
    const response = safeJsonParse(chat.response, null);
    if (!response || !Array.isArray(response.sources)) continue;
    let changed = false;
    const sources = response.sources.map((source) => {
      if (source?.docId !== docId || (source.deleted && !("text" in source)))
        return source;
      changed = true;
      return tombstone(source);
    });
    if (!changed) continue;
    await prisma.workspace_chats.update({
      where: { id: chat.id },
      data: { response: JSON.stringify({ ...response, sources }) },
    });
    rewritten++;
  }
  return rewritten;
}

module.exports = {
  tombstone,
  presentSource,
  resolveSources,
  activeDocIdsByWorkspace,
  activeDocIdsForWorkspace,
  activeDocIdsForNamespace,
  withTombstonedSources,
  tombstoneStoredSources,
};
