const MAX_ITEMS = 500;
const MAX_DOCPATH_LENGTH = 1024;

/**
 * update-embeddings 请求体的校验（网页与 /v1 共用）：adds 与 deletes 必须是
 * 文档路径字符串数组，单次最多 500 项，每项 1 到 1024 个字符；同一请求内的
 * 重复路径只保留一次。请求体无法解析或不合规时返回 error（调用方回 400）。
 * @param {import("express").Request} request
 * @returns {{adds: string[], deletes: string[], error: null} | {error: string}}
 */
function parseEmbeddingUpdate(request) {
  let body = request?.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return { error: "Request body must be a JSON object." };
    }
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { error: "Request body must be a JSON object." };

  const lists = {};
  for (const name of ["adds", "deletes"]) {
    const list = body[name] ?? [];
    if (!Array.isArray(list))
      return { error: `${name} must be an array of document paths.` };
    if (list.length > MAX_ITEMS)
      return { error: `${name} can contain at most ${MAX_ITEMS} items.` };
    if (
      list.some(
        (item) =>
          typeof item !== "string" ||
          item.length === 0 ||
          item.length > MAX_DOCPATH_LENGTH
      )
    )
      return {
        error: `Every item in ${name} must be a non-empty string of at most ${MAX_DOCPATH_LENGTH} characters.`,
      };
    lists[name] = [...new Set(list)];
  }
  return { adds: lists.adds, deletes: lists.deletes, error: null };
}

module.exports = { parseEmbeddingUpdate, MAX_ITEMS, MAX_DOCPATH_LENGTH };
