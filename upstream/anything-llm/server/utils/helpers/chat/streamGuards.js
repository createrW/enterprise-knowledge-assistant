const { attachAbortSignal, combineAbortSignals } = require("../abortSignals");

const DEFAULT_SSE_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_LLM_TTFT_TIMEOUT_MS = 20_000;

class TtftTimeoutError extends Error {
  constructor(timeoutMs) {
    const secs = Math.max(1, Math.round(timeoutMs / 1000));
    super(`Upstream model timed out before first token (${secs}s).`);
    this.name = "TtftTimeoutError";
    this.code = "ERR_TTFT_TIMEOUT";
    this.errorKind = "ttft_timeout";
    this.timeoutMs = timeoutMs;
  }
}

function parsePositiveMs(raw, fallback) {
  if (raw === "0" || raw === "off" || raw === "false") return 0;
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function sseHeartbeatIntervalMs(env = process.env) {
  return parsePositiveMs(
    env?.SSE_HEARTBEAT_INTERVAL_MS,
    DEFAULT_SSE_HEARTBEAT_INTERVAL_MS
  );
}

function llmTtftTimeoutMs(env = process.env) {
  return parsePositiveMs(env?.LLM_TTFT_TIMEOUT_MS, DEFAULT_LLM_TTFT_TIMEOUT_MS);
}

/**
 * 定时发送 SSE 注释心跳，防止反向代理（如 Cloudflare 约 100s 空闲超时）断流；
 * 连接关闭或流结束时自动清理定时器。
 */
function startSseHeartbeat(response, intervalMs = sseHeartbeatIntervalMs()) {
  if (!response || typeof response.write !== "function" || intervalMs <= 0) {
    return () => {};
  }

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    if (typeof response.removeListener === "function") {
      response.removeListener("close", stop);
      response.removeListener("finish", stop);
    }
  };

  const timer = setInterval(() => {
    if (response.writableEnded || response.destroyed) {
      stop();
      return;
    }
    try {
      response.write(": keepalive\n\n");
      response.flush?.();
    } catch {
      stop();
    }
  }, intervalMs);
  timer.unref?.();

  if (typeof response.once === "function") {
    response.once("close", stop);
    response.once("finish", stop);
  }
  return stop;
}

/**
 * 为单次对话生成“首字超时（TTFT）”守卫：在发出上游请求前计时，
 * 收到首个非空模型增量（token / reasoning）时立即解除，避免误杀长回答。
 */
function createTtftGuard({
  response = null,
  connector = null,
  timeoutMs = llmTtftTimeoutMs(),
  onTimeout = null,
} = {}) {
  const ttftController = new AbortController();
  const baseSignal = connector?.abortSignal ?? null;
  const combined = combineAbortSignals([baseSignal, ttftController.signal]);
  if (connector && combined) {
    attachAbortSignal(connector, combined);
    if (connector.delegateProvider) {
      attachAbortSignal(connector.delegateProvider, combined);
    }
  }

  const startedAtNs = process.hrtime.bigint();
  let timedOut = false;
  let cleared = false;
  let firstTokenSeen = false;
  let timer = null;
  const timeoutWaiters = new Set();

  const triggerTimeout = () => {
    if (cleared || firstTokenSeen || timedOut) return;
    timedOut = true;
    const err = new TtftTimeoutError(timeoutMs);
    try {
      onTimeout?.(err);
    } catch {}
    ttftController.abort(err);
    for (const rejectWaiter of timeoutWaiters) rejectWaiter(err);
    timeoutWaiters.clear();
  };

  if (timeoutMs > 0) {
    timer = setTimeout(triggerTimeout, timeoutMs);
    timer.unref?.();
  }

  const clear = () => {
    if (cleared) return;
    cleared = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    timeoutWaiters.clear();
    if (typeof response?.removeListener === "function") {
      response.removeListener("close", clear);
    }
  };

  const markFirstToken = () => {
    if (firstTokenSeen) return;
    firstTokenSeen = true;
    require("../../observability/metrics").recordChatStage(
      "llm_ttft",
      Number(process.hrtime.bigint() - startedAtNs) / 1e9
    );
    clear();
  };

  if (typeof response?.once === "function") {
    response.once("close", clear);
  }

  const race = (promise) => {
    if (timeoutMs <= 0) return promise;
    if (timedOut) return Promise.reject(new TtftTimeoutError(timeoutMs));

    // 防止已超时的上游 Promise 后续 reject 时变成未捕获异常。
    Promise.resolve(promise).catch(() => {});

    return new Promise((resolve, reject) => {
      const onReject = (err) => reject(err);
      timeoutWaiters.add(onReject);
      Promise.resolve(promise).then(
        (val) => {
          timeoutWaiters.delete(onReject);
          resolve(val);
        },
        (err) => {
          timeoutWaiters.delete(onReject);
          reject(err);
        }
      );
    });
  };

  return {
    timeoutMs,
    signal: ttftController.signal,
    isTimedOut: () => timedOut,
    hasFirstToken: () => firstTokenSeen,
    markFirstToken,
    clear,
    race,
    errorMessage: () => new TtftTimeoutError(timeoutMs).message,
  };
}

function classifyStreamError(error, ttftGuard = null) {
  if (
    ttftGuard?.isTimedOut?.() ||
    error?.code === "ERR_TTFT_TIMEOUT" ||
    error?.errorKind === "ttft_timeout"
  ) {
    return {
      errorKind: "ttft_timeout",
      message:
        error?.message ||
        ttftGuard?.errorMessage?.() ||
        new TtftTimeoutError(llmTtftTimeoutMs()).message,
    };
  }
  return {
    errorKind: error?.errorKind || "upstream_error",
    message: error?.message || "Upstream model error.",
  };
}

module.exports = {
  DEFAULT_SSE_HEARTBEAT_INTERVAL_MS,
  DEFAULT_LLM_TTFT_TIMEOUT_MS,
  TtftTimeoutError,
  sseHeartbeatIntervalMs,
  llmTtftTimeoutMs,
  startSseHeartbeat,
  createTtftGuard,
  classifyStreamError,
};
