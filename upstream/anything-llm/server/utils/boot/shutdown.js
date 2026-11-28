/**
 * 优雅停止（KTD15）。
 *
 * 收到 SIGTERM 或 SIGINT：
 *   就绪检查转为不通过 → 停止接收新连接 → 停止索引 worker 并等待当前尝试结束
 *   （最多 SHUTDOWN_GRACE_MS，默认 30 秒；到时未结束的任务保持 processing，下次启动时重新入队）
 *   → 停止后台任务 → 等待进行中的 HTTP 请求（同一个时限内，之后强制断开）→ 冲刷追踪 → 释放租约 → 退出 0。
 * 每一步都有时限，整体另有看门狗（宽限加 10 秒），保证在编排的 stop_grace_period（45 秒）之前退出。
 *
 * 失去租约时走同一条路径，但不等待索引尝试（另一个实例可能已经在写）、不释放租约，以退出码 75 退出。
 * 启动失败时也走这条路径：释放已取得的租约、停止已启动的 worker，再以启动任务的退出码退出。
 * 停止过程中再次收到信号：立即退出（128 加信号编号）。
 */

const SIGNAL_NUMBERS = { SIGINT: 2, SIGTERM: 15 };
const DEFAULT_GRACE_MS = 30_000;
const DEFAULT_STEP_TIMEOUT_MS = 3_000;
const WATCHDOG_EXTRA_MS = 10_000;

function positiveIntFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** 等待 promise，最多 ms 毫秒；返回是否按时完成。异常只记录，不中断停止流程。 */
async function within(promiseOrFn, ms, label, logger) {
  let timer = null;
  try {
    const work = Promise.resolve().then(() =>
      typeof promiseOrFn === "function" ? promiseOrFn() : promiseOrFn
    );
    const finished = await Promise.race([
      work.then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(0, ms));
      }),
    ]);
    if (!finished)
      logger.warn(`[shutdown] ${label} did not finish within ${ms}ms`);
    return finished;
  } catch (error) {
    logger.warn(`[shutdown] ${label} failed: ${error?.message}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 停止接收新连接；返回在全部连接结束时完成的 promise。 */
function closeServer(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections?.();
  });
}

/**
 * @param {object} options
 * @param {() => import("http").Server|null} [options.getServer]
 * @param {{stop: (o: {timeoutMs: number}) => Promise<{drained: boolean, jobId: number|null}>}} [options.worker]
 * @param {{release: () => Promise<boolean>}} [options.lease]
 * @param {() => any} [options.stopBackground] 停止后台任务
 * @param {() => any} [options.flushTracing] 冲刷追踪
 * @param {number} [options.graceMs]
 * @param {number} [options.stepTimeoutMs]
 * @param {(code: number) => void} [options.exit]
 */
function createShutdown({
  getServer = () => null,
  worker = null,
  lease = null,
  stopBackground = () => {},
  flushTracing = () => {},
  graceMs = positiveIntFromEnv("SHUTDOWN_GRACE_MS", DEFAULT_GRACE_MS),
  stepTimeoutMs = DEFAULT_STEP_TIMEOUT_MS,
  exit = (code) => process.exit(code),
  logger = console,
  now = () => Date.now(),
} = {}) {
  const state = { shuttingDown: false, reason: null };
  let running = null;

  /**
   * @param {{reason?: string, exitCode?: number, drainMs?: number, releaseLease?: boolean}} [options]
   */
  function shutdown({
    reason = "shutdown",
    exitCode = 0,
    drainMs = graceMs,
    releaseLease = true,
  } = {}) {
    if (running) return running;
    state.shuttingDown = true;
    state.reason = reason;
    const startedAt = now();
    const deadline = startedAt + drainMs;
    let exited = false;
    const finish = (code) => {
      if (exited) return;
      exited = true;
      exit(code);
    };
    const watchdog = setTimeout(() => {
      logger.error(
        `[shutdown] still running ${Math.round((drainMs + WATCHDOG_EXTRA_MS) / 1000)}s after ${reason}; exiting now`
      );
      finish(exitCode || 1);
    }, drainMs + WATCHDOG_EXTRA_MS);
    watchdog.unref?.();

    running = (async () => {
      logger.log(
        `[shutdown] ${reason}: stopping; waiting up to ${Math.round(drainMs / 1000)}s for the current indexing attempt`
      );
      const server = getServer();
      const connectionsClosed = closeServer(server);

      if (worker) {
        try {
          const { drained, jobId } = await worker.stop({ timeoutMs: drainMs });
          if (!drained)
            logger.warn(
              `[shutdown] indexing job ${jobId ?? "?"} was still running after ${Math.round(drainMs / 1000)}s; it will be requeued on the next start`
            );
        } catch (error) {
          logger.warn(
            `[shutdown] stopping the index worker failed: ${error?.message}`
          );
        }
      }
      await within(
        stopBackground,
        stepTimeoutMs,
        "stopping background jobs",
        logger
      );

      // 进行中的 HTTP 请求（包括流式对话）与索引共用同一个时限，之后强制断开
      const left = Math.max(0, deadline - now());
      if (
        !(await within(
          connectionsClosed,
          left,
          "closing HTTP connections",
          logger
        ))
      )
        server?.closeAllConnections?.();

      await within(flushTracing, stepTimeoutMs, "flushing traces", logger);
      if (releaseLease && lease)
        await within(
          () => lease.release(),
          stepTimeoutMs,
          "releasing the lease",
          logger
        );

      clearTimeout(watchdog);
      logger.log(
        `[shutdown] stopped after ${Math.round((now() - startedAt) / 100) / 10}s (${reason}), exit code ${exitCode}`
      );
      finish(exitCode);
    })();
    return running;
  }

  /** 安装 SIGTERM 与 SIGINT 处理。 */
  function install(processRef = process) {
    const onSignal = (signal) => {
      if (state.shuttingDown) {
        logger.warn(`[shutdown] ${signal} received again; exiting immediately`);
        exit(128 + (SIGNAL_NUMBERS[signal] || 0));
        return;
      }
      shutdown({ reason: signal, exitCode: 0 });
    };
    processRef.on("SIGTERM", () => onSignal("SIGTERM"));
    processRef.on("SIGINT", () => onSignal("SIGINT"));
  }

  return { state, shutdown, install };
}

module.exports = {
  createShutdown,
  closeServer,
  DEFAULT_GRACE_MS,
  WATCHDOG_EXTRA_MS,
};
