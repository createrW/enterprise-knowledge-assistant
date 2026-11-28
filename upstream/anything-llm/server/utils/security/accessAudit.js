/**
 * 文档访问审计（U13，KTD26）。
 *
 * 文档内容查看与原件下载写入审计事件（event_logs）与结构化日志，字段：访问者（用户 ID 与用户名）、部门（工作区）、
 * 文档（docId 与文件名）、入口（web 或 v1）、key 前缀（/v1）、关联 ID（EventLogs 自动附加）。
 * 结构化日志便于运维转存到日志平台：上游允许管理员清空事件表，单靠事件表不足以留痕（写入残余风险）。
 *   - 内容查看：同一访问者经同一入口（网页，或 /v1 的同一把 key）查看同一文档，每 10 分钟合并为一条
 *     （引用查看器翻页、反复打开同一段落不刷屏）。入口与 key 不同的分开记：同一员工的脚本用 key 批量读取，
 *     不能因为他刚在网页上看过就不留痕。合并窗口用带上限的内存表（最多 10000 项，最老的先淘汰）；
 *     重启后清空，至多多记几条。
 *   - 原件下载：每次都记。
 * 审计写入失败只记录错误，不影响用户读取文档。
 */
const { EventLogs } = require("../../models/eventLogs");

const MERGE_WINDOW_MS = 10 * 60_000;
const MAX_ENTRIES = 10_000;
const EVENTS = {
  content_view: "document_content_viewed",
  original_download: "document_original_downloaded",
};

// 键 -> 最近一次记录的时间；按记录顺序排列（重新记录时先删再插），最老的在最前
const recentViews = new Map();

/** 审计中给人看的文档名：上传时的标题（存在 metadata 里）；读不出来时退回存储文件名。 */
function documentTitle(document) {
  try {
    const metadata =
      typeof document.metadata === "string"
        ? JSON.parse(document.metadata)
        : document.metadata;
    if (metadata?.title) return String(metadata.title);
  } catch {
    // metadata 不是合法 JSON：退回存储文件名
  }
  return document.filename ?? null;
}

function shouldRecordView(key, now) {
  const last = recentViews.get(key);
  if (last !== undefined && now - last < MERGE_WINDOW_MS) return false;
  recentViews.delete(key);
  recentViews.set(key, now);
  for (const [oldest, at] of recentViews) {
    if (recentViews.size <= MAX_ENTRIES && now - at < MERGE_WINDOW_MS) break;
    recentViews.delete(oldest);
  }
  return true;
}

/**
 * @param {"content_view"|"original_download"} kind
 * @param {object} options
 * @param {{id?: number, username?: string}|null} [options.user] 访问者（单用户模式下为空）
 * @param {{workspace: object, document: object}} options.access canAccessDocument 的结果
 * @param {"web"|"v1"} options.surface 入口
 * @param {string|null} [options.keyPrefix] /v1 的 key 前缀（不是 key 本身）
 * @returns {Promise<boolean>} 是否写入了一条事件（合并掉的查看、事件表写入失败都返回 false）
 */
async function recordDocumentAccess(
  kind,
  { user = null, access, surface, keyPrefix = null, now = Date.now() }
) {
  try {
    if (!EVENTS[kind] || !access?.document || !access?.workspace) return false;
    const mergeKey = [
      user?.id ?? "anonymous",
      surface,
      keyPrefix ?? "",
      access.workspace.id,
      access.document.docId,
    ].join("|");
    if (kind === "content_view" && !shouldRecordView(mergeKey, now))
      return false;
    const metadata = {
      workspace: access.workspace.slug,
      workspaceName: access.workspace.name ?? null,
      docId: access.document.docId,
      document: documentTitle(access.document),
      surface,
      username: user?.username ?? null,
      ...(keyPrefix ? { apiKeyPrefix: keyPrefix } : {}),
    };
    const { eventLog } = await EventLogs.logEvent(
      EVENTS[kind],
      metadata,
      user?.id ?? null
    );
    // 事件表写不进去时，结构化日志照写（运维转存后仍有记录），返回值如实说明事件没有写入
    require("../logger").logStructured("info", "document_access", {
      kind,
      userId: user?.id ?? null,
      eventLogged: !!eventLog,
      ...metadata,
    });
    return !!eventLog;
  } catch (error) {
    console.error(`[access-audit] failed to record ${kind}: ${error?.message}`);
    return false;
  }
}

module.exports = {
  recordDocumentAccess,
  MERGE_WINDOW_MS,
  MAX_ENTRIES,
  /** 仅供测试 */
  _recentViewCount: () => recentViews.size,
  _resetRecentViews: () => recentViews.clear(),
};
