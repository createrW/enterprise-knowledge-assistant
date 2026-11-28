/**
 * 启动任务（KTD15）：在开始监听之前按固定顺序执行，HTTP 与 HTTPS 两条启动路径共用。
 *
 * 顺序写死在 bootTasks 里，后续单元在注明的位置插入自己的步骤：
 *   [路由清单，U25] → 取得租约 → 旧 key 升级 → [凭证加密迁移，U14] → [工具调用对账，U26]
 *   → 上游的数据迁移与初始化 → 启动索引 worker → 开始监听 → 预热（不阻塞监听）
 *
 * 关键任务失败（重试用尽）时抛出 BootTaskError，调用方以它的退出码退出，不开始监听：
 *   75 租约被另一个实例占用；1 其他启动失败。（密钥配置错误的 78 由 index.js 最前面的密钥校验直接退出）
 * 预热任务（遥测、上下文窗口预加载、推送通知、Telegram）依赖外部服务，放在监听之后执行，
 * 失败只记录：外部服务的故障不应阻止知识库启动，与上游原来“监听之后再做、出错不影响服务”的行为一致。
 */

const EXIT_FAILURE = 1;

class BootTaskError extends Error {
  constructor(task, cause, exitCode) {
    super(`Startup task "${task}" failed: ${cause?.message || cause}`);
    this.name = "BootTaskError";
    this.task = task;
    this.cause = cause;
    this.exitCode = exitCode;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 依次执行任务。
 * 任务：{ name, run, critical = true, attempts = 1, retryDelayMs = 1000 }
 * shouldStop 在每个任务之前检查：返回 true（例如启动期间收到停止信号）就不再执行后面的任务。
 * @returns {Promise<{completed: string[], skipped: string[], aborted: boolean}>}
 * @throws {BootTaskError} 关键任务重试用尽仍失败
 */
async function runBootTasks(
  tasks,
  { logger = console, sleep = defaultSleep, shouldStop = () => false } = {}
) {
  const outcome = { completed: [], skipped: [], aborted: false };
  for (const task of tasks) {
    if (shouldStop()) {
      outcome.aborted = true;
      return outcome;
    }
    const attempts = Math.max(1, task.attempts ?? 1);
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await task.run();
        lastError = null;
        break;
      } catch (error) {
        lastError = error ?? new Error("unknown error");
        if (attempt < attempts) {
          logger.warn(
            `[boot] ${task.name} failed (attempt ${attempt}/${attempts}): ${lastError.message}; retrying`
          );
          await sleep(task.retryDelayMs ?? 1_000);
        }
      }
    }
    if (!lastError) {
      outcome.completed.push(task.name);
      continue;
    }
    if (task.critical === false) {
      logger.error(
        `[boot] ${task.name} failed and was skipped: ${lastError.message}`
      );
      outcome.skipped.push(task.name);
      continue;
    }
    throw new BootTaskError(
      task.name,
      lastError,
      Number.isInteger(lastError.exitCode)
        ? lastError.exitCode
        : task.exitCode ?? EXIT_FAILURE
    );
  }
  return outcome;
}

/**
 * 启动任务清单。
 * @param {object} context
 * @param {import("./instanceLease").InstanceLease} context.lease
 * @param {import("../DocumentIndexWorker").DocumentIndexWorker} context.worker
 * @param {(info: {reason: string}) => any} context.onLeaseLost 失去租约时调用
 * @returns {{beforeListen: object[], afterListen: object[]}}
 */
function bootTasks({ lease, worker, onLeaseLost }) {
  const beforeListen = [
    // 密钥校验（U13）不在这里：它在 index.js 最前面、加载其他模块之前执行（validatedRequest 在模块加载时
    // 就实例化加密管理器，缺失的密钥会被立刻生成并写回配置，等到启动任务就来不及了）
    // [U25] 全站路由清单检查插在这里
    {
      name: "instance lease",
      run: async () => {
        await lease.acquire();
        // 取得后立即开始续约：后面的启动任务（例如大库上的 VACUUM）可能比 TTL 更久
        lease.startRenewal({ onLost: onLeaseLost });
        worker.setClaimGuard(() => lease.isHeld());
      },
    },
    {
      name: "legacy API key upgrade",
      attempts: 3,
      retryDelayMs: 1_000,
      run: () => require("./upgradeLegacyApiKeys")(),
    },
    // [U14，KTD19] 工具凭证的加密迁移插在这里
    // [U26，KTD10] 工具调用对账插在这里
    {
      // 必须在 markOnboarded 之前，否则全新实例会被误认为已有实例
      name: "web browsing default",
      critical: false,
      run: () => require("./migrateWebBrowsingToDefault")(),
    },
    {
      name: "onboarding marker",
      critical: false,
      run: () => require("./markOnboarded")(),
    },
    {
      name: "communication key",
      run: () => {
        const { CommunicationKey } = require("../comKey");
        new CommunicationKey(true);
      },
    },
    {
      name: "encryption manager",
      run: () => {
        const { EncryptionManager } = require("../EncryptionManager");
        new EncryptionManager();
      },
    },
    {
      name: "background jobs",
      critical: false,
      run: () => {
        const { BackgroundService } = require("../BackgroundWorkers");
        return new BackgroundService().boot();
      },
    },
    {
      // worker 启动失败（例如数据库不可用）不再变成未处理的拒绝，而是让启动失败
      name: "document index worker",
      run: () => worker.start(),
    },
  ];

  const afterListen = [
    {
      name: "telemetry",
      critical: false,
      run: () => require("../telemetry")(),
    },
    {
      name: "context windows",
      critical: false,
      run: () => require("./eagerLoadContextWindows")(),
    },
    {
      name: "push notifications",
      critical: false,
      run: () => {
        const { PushNotifications } = require("../PushNotifications");
        return PushNotifications.setupPushNotificationService();
      },
    },
    {
      name: "telegram bot",
      critical: false,
      run: () => {
        const { TelegramBotService } = require("../telegramBot");
        return TelegramBotService.bootIfActive();
      },
    },
  ];

  return { beforeListen, afterListen };
}

/**
 * 注册 U11 的两个就绪探针（KTD8）：本实例持有租约；启动任务已完成且没有在停止。
 * @returns {() => void} 取消注册
 */
function registerBootProbes({ lease, isBootCompleted, isShuttingDown }) {
  const { registerProbe } = require("../observability/readiness");
  const removeLease = registerProbe("lease", () => lease.isHeld());
  const removeBoot = registerProbe(
    "boot",
    () => isBootCompleted() === true && isShuttingDown() !== true
  );
  return () => {
    removeLease();
    removeBoot();
  };
}

module.exports = {
  BootTaskError,
  runBootTasks,
  bootTasks,
  registerBootProbes,
  EXIT_FAILURE,
};
