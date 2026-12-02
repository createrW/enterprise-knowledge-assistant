// 评测运行器的 HTTP 客户端与失败分类（零依赖，只用 Node 内置的 fetch）。
// 退出码约定：0 通过；1 质量未达标（门槛指标不满足，见 metrics.mjs 的 evaluateGates）；2 基础设施失败。
// 基础设施失败一律抛 InfraError：网络错误、超时、非预期的 HTTP 状态、索引任务失败、模型端点报错等。
// 质量问题从不抛异常，而是记入逐题结果，由门槛比较决定退出码 1。

export const EXIT = Object.freeze({ PASS: 0, QUALITY_FAIL: 1, INFRA_FAIL: 2 });

export class InfraError extends Error {
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "InfraError";
  }
}

function parseBody(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // 非 JSON 响应（HTML 错误页、纯文本）保留原文，由调用方按状态码判断
    return text;
  }
}

/**
 * 创建绑定到某个 AnythingLLM 实例的客户端。route 不含 /api 前缀。
 * call() 不对非 2xx 抛错（越权探测需要检查 404）；expectOk() 把非 2xx 视为基础设施失败。
 */
export function createClient({ baseUrl, timeoutMs = 120_000 }) {
  const root = baseUrl.replace(/\/$/, "");

  async function call(method, route, { bearer, json, form, timeout = timeoutMs } = {}) {
    const headers = {};
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    let body;
    if (json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(json);
    } else if (form) {
      body = form;
    }
    const started = performance.now();
    let res;
    let text;
    const maxAttempts = method === "GET" ? 3 : 1;
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        res = await fetch(`${root}/api${route}`, { method, headers, body, signal: AbortSignal.timeout(timeout) });
        text = await res.text();
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        if (attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
        }
      }
    }
    if (lastError) {
      const detail = lastError.cause ? ` (${lastError.cause.code ?? lastError.cause.message ?? lastError.cause})` : "";
      throw new InfraError(`${method} /api${route} 请求失败：${lastError.message}${detail}`, { cause: lastError });
    }
    return { status: res.status, data: parseBody(text), text, ms: performance.now() - started };
  }

  async function expectOk(method, route, options = {}) {
    const res = await call(method, route, options);
    if (res.status < 200 || res.status >= 300) {
      throw new InfraError(`${method} /api${route} 返回 HTTP ${res.status}：${res.text.slice(0, 300)}`);
    }
    return res.data;
  }

  return { call, expectOk };
}

/** 在截止时间内轮询 probe()，返回第一个非 null 的结果；超时抛 InfraError。 */
export async function pollUntil(label, probe, { timeoutMs, intervalMs = 500 }) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const { done, value, state } = await probe();
    if (done) return value;
    last = state;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new InfraError(`${label} 在 ${timeoutMs}ms 内没有完成，最后状态：${JSON.stringify(last)}`);
}
