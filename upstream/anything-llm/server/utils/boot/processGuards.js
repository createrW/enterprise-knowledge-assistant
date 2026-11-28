/**
 * 进程级防护（KTD3）。
 *
 * - unhandledRejection：记录并计数，进程继续运行。来源是请求内未包装的异步代码，
 *   进程状态没有被破坏；Node 的默认行为是直接退出，一个请求就能打崩服务。
 * - uncaughtException：记录后快速停止并以非零码退出，由编排的重启策略拉起，
 *   因为此时进程状态已不可信。停止钩子最多等待 `shutdownTimeoutMs`，
 *   不等待进行中的索引尝试（重启后由索引任务的回收逻辑接手）。
 */

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5000;

// 进程内计数，供测试与诊断读取；同样的事件计入指标 ckb_unhandled_errors_total。
const counters = { unhandledRejection: 0, uncaughtException: 0 };
const fastShutdownHooks = new Set();
const installedOn = new WeakSet();

/**
 * 注册快速停止时要执行的钩子（例如释放租约、冲刷日志）。
 * @param {() => any} hook
 * @returns {() => void} 取消注册
 */
function registerFastShutdownHook(hook) {
  fastShutdownHooks.add(hook);
  return () => fastShutdownHooks.delete(hook);
}

async function runFastShutdownHooks(reason) {
  await Promise.allSettled(
    [...fastShutdownHooks].map(async (hook) => hook({ reason }))
  );
}

/** 计入 ckb_unhandled_errors_total（KTD6）；指标模块按需加载，记录失败不影响防护本身。 */
function recordUnhandled(kind) {
  try {
    require("../observability/metrics").recordUnhandledError(kind);
  } catch {
    // 忽略
  }
}

function describe(reason) {
  if (reason instanceof Error) return reason.stack || reason.message;
  try {
    return typeof reason === "string" ? reason : JSON.stringify(reason);
  } catch {
    return String(reason);
  }
}

/**
 * @param {object} [options]
 * @param {NodeJS.Process|import("events").EventEmitter} [options.processRef]
 * @param {{ error: Function }} [options.logger]
 * @param {(info: {reason: string}) => any} [options.shutdown] 快速停止
 * @param {(code: number) => void} [options.exit]
 * @param {number} [options.shutdownTimeoutMs]
 * @returns {boolean} 是否新安装（同一个进程对象只安装一次）
 */
function installProcessGuards({
  processRef = process,
  logger = console,
  shutdown = runFastShutdownHooks,
  exit = (code) => processRef.exit(code),
  shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
} = {}) {
  if (installedOn.has(processRef)) return false;
  installedOn.add(processRef);

  processRef.on("unhandledRejection", (reason) => {
    counters.unhandledRejection += 1;
    recordUnhandled("rejection");
    logger.error(
      `[process] unhandledRejection #${counters.unhandledRejection} (process keeps running): ${describe(reason)}`
    );
  });

  let stopping = false;
  processRef.on("uncaughtException", (error, origin) => {
    counters.uncaughtException += 1;
    recordUnhandled("exception");
    logger.error(
      `[process] uncaughtException (${origin || "uncaughtException"}), stopping: ${describe(error)}`
    );
    // 停止过程中再次出错只记录，不重复触发停止。
    if (stopping) return;
    stopping = true;
    processRef.exitCode = 1;

    let exited = false;
    const finish = () => {
      if (exited) return;
      exited = true;
      exit(1);
    };
    const timer = setTimeout(finish, shutdownTimeoutMs);
    Promise.resolve()
      .then(() => shutdown({ reason: "uncaughtException" }))
      .catch((shutdownError) =>
        logger.error(
          `[process] fast shutdown failed: ${describe(shutdownError)}`
        )
      )
      .finally(() => {
        clearTimeout(timer);
        finish();
      });
  });
  return true;
}

/** @returns {{unhandledRejection: number, uncaughtException: number}} */
function processGuardCounters() {
  return { ...counters };
}

module.exports = {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  installProcessGuards,
  processGuardCounters,
  registerFastShutdownHook,
};
