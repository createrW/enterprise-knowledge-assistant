const prisma = require("../../prisma");
const { safeJsonParse } = require("../../http");

/**
 * 历史回答中保存的引用，存活时间比被引用的文档更长。文档一旦不再是工作区的
 * 活动文档（已移除、被替换或已清理），它的每条引用都显示为墓碑：只保留是哪份
 * 文档，不再有正文。"活动" 以 workspace_documents 表为准。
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
 * 客户端看到的引用：描述已存储文档的字段（页码映射、原件存放位置）会被去掉，
 * `file://` 形式的 url 只保留文件名，绝不暴露服务器路径。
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
 * 把非活动文档的引用替换为墓碑。在 chunk 带上 docId 之前记录的引用无法归属
 * 到文档，保持原样（`presentSource` 的处理除外）。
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
 * 按工作区分组的活动文档 id。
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
 * 拥有某个向量 namespace（即其 slug）的工作区的活动文档 id。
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
 * 返回对话记录行，其已存储的 `response.sources` 中非活动文档的引用已替换为
 * 墓碑。行是复制的，绝不原地修改。
 * @template T
 * @param {T[]} chats - workspace_chats 行（需要 `workspaceId` 和 `response`）
 * @returns {Promise<T[]>}
 */
async function withTombstonedSources(chats = []) {
  if (!Array.isArray(chats) || chats.length === 0) return chats;

  // 只有带可归属到文档的引用、或存储了文件路径的对话需要改写；其余原样返回。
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
 * 文档的向量被清理后，把已存储的该文档引用永久改写为墓碑。
 * @param {number} workspaceId
 * @param {string} docId
 * @returns {Promise<number>} 被改写的对话数量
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
