// 播种脚本与 e2e 客户端共用的 HTTP 包装（零依赖）：每个请求都有截止时间，
// 覆盖连接、等待响应头与读取响应体；超时的错误写明方法、地址与时限，不会无限期挂起。
// CKB_HTTP_TIMEOUT_MS 可调整默认时限。

export const DEFAULT_TIMEOUT_MS = Number(process.env.CKB_HTTP_TIMEOUT_MS) > 0 ? Number(process.env.CKB_HTTP_TIMEOUT_MS) : 60_000;

export class HttpTimeoutError extends Error {
  constructor(method, url, timeoutMs) {
    super(`请求超时（${timeoutMs} 毫秒）：${method} ${url}`);
    this.name = "HttpTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/**
 * 发起请求并读取完整响应体。
 * @param {string|URL} url
 * @param {RequestInit & { timeoutMs?: number, as?: "text"|"buffer" }} [options]
 * @returns {Promise<{ status: number, ok: boolean, headers: Headers, text?: string, body?: Buffer }>}
 */
export async function request(url, { timeoutMs = DEFAULT_TIMEOUT_MS, as = "text", signal, ...init } = {}) {
  const method = init.method || "GET";
  const deadline = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const res = await fetch(url, { ...init, signal: combined });
    const payload = as === "buffer" ? { body: Buffer.from(await res.arrayBuffer()) } : { text: await res.text() };
    return { status: res.status, ok: res.ok, headers: res.headers, ...payload };
  } catch (error) {
    if (deadline.aborted) throw new HttpTimeoutError(method, String(url), timeoutMs);
    throw error;
  }
}

/** 解析 JSON 文本；不是 JSON 时返回原文（例如 HTML 或纯文本错误）。 */
export function parseJsonOrText(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
