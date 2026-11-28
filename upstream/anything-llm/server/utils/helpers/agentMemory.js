/**
 * Agent 记忆写入向量库时使用的 docId 前缀（U4，indexing-8）。
 *
 * 检索只返回工作区活动文档（workspace_documents 中登记的 docId）的向量，
 * 而记忆不是文档、没有登记记录：没有标记时，记忆写进去之后永远检索不到。
 * 带这个前缀的行被活动文档过滤保留；不带前缀、也不在登记中的行仍被过滤。
 */
const AGENT_MEMORY_DOC_PREFIX = "agent-memory:";

/** @param {unknown} docId */
function isAgentMemoryDocId(docId) {
  return typeof docId === "string" && docId.startsWith(AGENT_MEMORY_DOC_PREFIX);
}

module.exports = { AGENT_MEMORY_DOC_PREFIX, isAgentMemoryDocId };
