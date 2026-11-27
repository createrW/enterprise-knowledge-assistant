const fs = require("fs");
const path = require("path");
const { Workspace } = require("../models/workspace");
const { Document } = require("../models/documents");
const { fileData, originalFilePath } = require("./files");
const { TextSplitter } = require("./TextSplitter");

/** The one body for every refused document request (missing, removed or not visible). */
const DOCUMENT_NOT_FOUND = { error: "Document not found." };

/** Characters shown before and after a cited chunk of a document without pages. */
const CONTEXT_CHARS = 600;

/** The collector joins PDF pages with "\n\n". */
const PAGE_SEPARATOR_LENGTH = 2;

const ORIGINAL_CONTENT_TYPES = {
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * The single access rule for a document's content and original file, shared by
 * the Web and /v1 endpoints: the caller can open the workspace (membership is
 * resolved like every workspace route) and the document is active in it.
 * Every failure is the same `null`, so a document of another workspace cannot be
 * told apart from one that does not exist.
 * @param {Object} params
 * @param {object|null} params.user - session or API key user (null in single-user mode)
 * @param {boolean} params.multiUser
 * @param {string} params.slug - workspace slug from the request
 * @param {string} params.docId - document id from the request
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
 * The part of a document a citation points to: the page(s) the chunk spans for
 * paged documents (a chunk crossing pages covers every page it touches), a
 * window of characters around the chunk otherwise. `highlight` is relative to
 * `text`; `start`/`end` are offsets in the whole document text.
 * @param {{pageContent?: string, pageOffsets?: {page: number, start: number}[]}} data - the document file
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
 * The original upload kept for a document file, if any.
 * @param {object} data - the document file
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

/** @returns {Promise<object|null>} the document file, or null when it cannot be read */
async function readDocumentFile(document) {
  try {
    return await fileData(document.docpath);
  } catch {
    return null;
  }
}

/**
 * Content endpoint payload for an accessible document.
 * @param {{docId: string, docpath: string}} document - active workspace document
 * @param {object} cite - query parameters (chunkStart, chunkEnd, page)
 * @returns {Promise<object|null>} null when the document file is gone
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
 * The original file of an accessible document.
 * @param {{docpath: string}} document - active workspace document
 * @returns {Promise<ReturnType<typeof originalOf>>}
 */
async function documentOriginal(document) {
  const data = await readDocumentFile(document);
  return data ? originalOf(data) : null;
}

/**
 * Send an original as a download that browsers never render or sniff.
 * @param {import("express").Response} response
 * @param {{filePath: string, filename: string, contentType: string}} original
 */
function sendOriginal(response, original) {
  // Relative to its folder, so `dotfiles` judges only the file name, not a
  // storage directory that happens to sit under a hidden folder.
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
