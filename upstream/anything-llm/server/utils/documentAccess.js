const fs = require("fs");
const path = require("path");
const { Workspace } = require("../models/workspace");
const { Document } = require("../models/documents");
const { fileData, originalFilePath } = require("./files");
const { TextSplitter } = require("./TextSplitter");

/** 所有被拒绝的文档请求（不存在、已移除或不可见）共用的同一个响应体。 */
const DOCUMENT_NOT_FOUND = { error: "Document not found." };

/** 无分页文档中，被引用 chunk 前后各显示的字符数。 */
const CONTEXT_CHARS = 600;

/** collector 用 "\n\n" 拼接 PDF 的各页。 */
const PAGE_SEPARATOR_LENGTH = 2;

const ORIGINAL_CONTENT_TYPES = {
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * 文档内容与原件的唯一访问规则，Web 与 /v1 接口共用：调用方能打开该工作区
 * （成员关系的判定与所有工作区路由一致），且该文档在其中是活动文档。
 * 任何失败都返回同样的 `null`，因此无法区分其他工作区的文档与不存在的文档。
 * @param {Object} params
 * @param {object|null} params.user - 会话用户或 API key 对应的用户（单用户模式下为 null）
 * @param {boolean} params.multiUser
 * @param {string} params.slug - 请求中的工作区 slug
 * @param {string} params.docId - 请求中的文档 id
 * @returns {Promise<{workspace: object, document: object}|null>}
 */
async function canAccessDocument({
  user = null,
  multiUser = false,
  slug = null,
  docId = null,
}) {
  if (!slug || !docId) return null;
  if (multiUser && !user) return null;
  const workspace = multiUser
    ? await Workspace.getWithUser(user, { slug: String(slug) })
    : await Workspace.get({ slug: String(slug) });
  if (!workspace) return null;
  const document = await Document.get({
    workspaceId: workspace.id,
    docId: String(docId),
  });
  if (!document) return null;
  return { workspace, document };
}

/** @returns {number|null} */
function integerOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}

/**
 * 引用所指向的文档部分：分页文档取 chunk 跨越的页（跨页 chunk 覆盖其触及的
 * 每一页），否则取 chunk 周围的一段字符窗口。`highlight` 相对于 `text`；
 * `start`/`end` 是在整篇文档文本中的偏移。
 * @param {{pageContent?: string, pageOffsets?: {page: number, start: number}[]}} data - 文档文件
 * @param {{chunkStart?: number|string, chunkEnd?: number|string, page?: number|string}} cite
 */
function contentWindow(data = {}, cite = {}) {
  const text = String(data.pageContent ?? "");
  const pages =
    Array.isArray(data.pageOffsets) && data.pageOffsets.length > 0
      ? data.pageOffsets
      : null;
  const chunkStart = integerOrNull(cite.chunkStart);
  const chunkEnd = integerOrNull(cite.chunkEnd);
  const chunk =
    chunkStart !== null &&
    chunkEnd !== null &&
    chunkStart >= 0 &&
    chunkEnd > chunkStart &&
    chunkEnd <= text.length
      ? { start: chunkStart, end: chunkEnd }
      : null;

  let start;
  let end;
  let pageRange = null;
  if (pages) {
    const requested = integerOrNull(cite.page);
    const indexOf = (page) =>
      Math.max(
        0,
        pages.findIndex((entry) => entry.page === page)
      );
    const fromIndex = indexOf(
      chunk ? TextSplitter.pageAt(pages, chunk.start) : requested
    );
    const toIndex = chunk
      ? Math.max(fromIndex, indexOf(TextSplitter.pageAt(pages, chunk.end - 1)))
      : fromIndex;
    const fromPage = pages[fromIndex].page;
    const toPage = pages[toIndex].page;
    start = pages[fromIndex].start;
    end =
      toIndex + 1 < pages.length
        ? pages[toIndex + 1].start - PAGE_SEPARATOR_LENGTH
        : text.length;
    pageRange = { from: fromPage, to: toPage };
  } else {
    start = chunk ? Math.max(0, chunk.start - CONTEXT_CHARS) : 0;
    end = Math.min(
      text.length,
      chunk ? chunk.end + CONTEXT_CHARS : CONTEXT_CHARS * 2
    );
  }

  return {
    text: text.slice(start, end),
    start,
    end,
    length: text.length,
    pages: pageRange,
    highlight: chunk
      ? {
          start: Math.max(0, chunk.start - start),
          end: Math.min(end, chunk.end) - start,
        }
      : null,
  };
}

/**
 * 文档文件保留的原件（如有）。
 * @param {object} data - 文档文件
 * @returns {{filePath: string, extension: string, filename: string, contentType: string}|null}
 */
function originalOf(data = {}) {
  const filePath = originalFilePath(data.originalPath);
  if (!filePath || !fs.existsSync(filePath)) return null;
  const extension = path.extname(filePath).toLowerCase();
  const title = String(data.title || "document");
  return {
    filePath,
    extension,
    filename: title.toLowerCase().endsWith(extension)
      ? title
      : `${title}${extension}`,
    contentType:
      ORIGINAL_CONTENT_TYPES[extension] || "application/octet-stream",
  };
}

/** @returns {Promise<object|null>} 文档文件，无法读取时为 null */
async function readDocumentFile(document) {
  try {
    return await fileData(document.docpath);
  } catch {
    return null;
  }
}

/**
 * 可访问文档的内容接口响应体。
 * @param {{docId: string, docpath: string}} document - 工作区的活动文档
 * @param {object} cite - 查询参数（chunkStart、chunkEnd、page）
 * @returns {Promise<object|null>} 文档文件已不存在时为 null
 */
async function documentContent(document, cite = {}) {
  const data = await readDocumentFile(document);
  if (!data) return null;
  const original = originalOf(data);
  return {
    document: {
      docId: document.docId,
      title: data.title || null,
      original: original ? { type: original.extension.slice(1) } : null,
    },
    window: contentWindow(data, cite),
  };
}

/**
 * 可访问文档的原件。
 * @param {{docpath: string}} document - 工作区的活动文档
 * @returns {Promise<ReturnType<typeof originalOf>>}
 */
async function documentOriginal(document) {
  const data = await readDocumentFile(document);
  return data ? originalOf(data) : null;
}

/**
 * 以下载方式发送原件，浏览器不会渲染或嗅探其内容。
 * @param {import("express").Response} response
 * @param {{filePath: string, filename: string, contentType: string}} original
 */
function sendOriginal(response, original) {
  // 使用相对其所在目录的路径，使 `dotfiles` 只判断文件名，而不会因存储目录
  // 恰好位于隐藏目录下而误判。
  response.download(path.basename(original.filePath), original.filename, {
    root: path.dirname(original.filePath),
    headers: {
      "Content-Type": original.contentType,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
      "Cache-Control": "private, no-store",
    },
    dotfiles: "deny",
  });
}

module.exports = {
  DOCUMENT_NOT_FOUND,
  canAccessDocument,
  contentWindow,
  documentContent,
  documentOriginal,
  sendOriginal,
};
