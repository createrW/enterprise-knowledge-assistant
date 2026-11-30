/**
 * 索引失败的真实分类：瞬时（值得按退避重试）还是永久（重试不会改变结果，
 * 首次失败就该停）。此前整条链路只有一个手写的布尔值 `retryable`，嵌入服务
 * 返回的 401/400/404 这类配置错误会被当成瞬时错误，白白消耗 `maxAttempts`
 * 里的重试预算（约两次尝试、30 秒退避）才最终失败。
 */
const ErrorKind = Object.freeze({
  missingSource: "missing_source",
  embedderConfig: "embedder_config",
  embedderRateLimited: "embedder_rate_limited",
  embedderServerError: "embedder_server_error",
  network: "network",
  timeout: "timeout",
  unknown: "unknown",
});

/** 首次失败即永久、不会再被重试的分类。 */
const PERMANENT_KINDS = new Set([
  ErrorKind.missingSource,
  ErrorKind.embedderConfig,
]);

/**
 * 按嵌入服务返回的 HTTP 状态码分类一次嵌入失败。
 * @param {{status?: number, message?: string}} [info]
 *   `status` 来自 openai SDK 异常对象的 `status` 属性（数字 HTTP 状态码）；
 *   没有状态码（连接失败、DNS 失败、超时等网络层错误）时按瞬时处理。
 * @returns {{kind: string, retryable: boolean}}
 */
function classifyEmbedderError({ status } = {}) {
  if (typeof status === "number") {
    if (status === 429)
      return { kind: ErrorKind.embedderRateLimited, retryable: true };
    if (status >= 500)
      return { kind: ErrorKind.embedderServerError, retryable: true };
    if (status >= 400)
      return { kind: ErrorKind.embedderConfig, retryable: false };
  }
  return { kind: ErrorKind.network, retryable: true };
}

module.exports = { ErrorKind, PERMANENT_KINDS, classifyEmbedderError };
