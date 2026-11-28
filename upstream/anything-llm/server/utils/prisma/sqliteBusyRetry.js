/**
 * SQLite 锁冲突的有界重试。
 *
 * Prisma 以 DEFERRED 方式开启 SQLite 的隐式事务，update、delete、deleteMany、upsert 等操作
 * 先读后写：读取时拿共享锁，写入时再升级。若此刻另一个连接正在提交写入，SQLite 为避免死锁
 * 直接返回忙，不经过等待，Prisma 报 "Timed out during query execution"。实测 8 个连接并发
 * update 同一行时约一半失败，deleteMany 与并发插入交错时九成失败。
 *
 * 失败的隐式事务整体回滚、没有部分写入，所以对单个操作重试是安全的。只重试事务之外的模型
 * 写操作：交互式或批量事务中的语句失败后整个事务已不可用，需要整笔重来（先读后写的交互式
 * 事务用 writeTransaction 先取写锁，从根本上避免升级）。
 *
 * 同一条报错也可能来自等满忙等待（实测约 5.3 秒）的锁等待超时：写锁被别的事务长时间占用。
 * 这时已经等了很久，再重试只会把请求成倍挂起。所以重试只在总时间预算（默认 2 秒）内进行：
 * 锁升级冲突在毫秒级失败，会被重试；等满忙等待的超时直接抛出。
 *
 * 用的是 Prisma 5 的 $use 中间件；Prisma 6 移除了它，升级时需改为 client extension
 * （sqliteBusyRetry.test.js 中有用例检查真实客户端能装上，升级后会失败提醒）。
 */

const RETRYABLE_ACTIONS = new Set([
  "create",
  "createMany",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
]);
const BUSY_PATTERNS = [
  /Timed out during query execution/i,
  /SQLITE_BUSY/,
  /database is locked/i,
];

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @returns {boolean} 是否为 SQLite 锁冲突（忙）导致的失败 */
function isSqliteBusyError(error) {
  const message = String(error?.message ?? "");
  return BUSY_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * Prisma 中间件：事务之外的模型写操作遇到 SQLite 忙时，按指数退避加抖动重试。
 * @param {{attempts?: number, baseDelayMs?: number, maxDelayMs?: number, maxElapsedMs?: number,
 *          sleep?: (ms: number) => Promise<void>, random?: () => number, now?: () => number,
 *          onRetry?: (info: {model: string, action: string, attempt: number, delayMs: number}) => void}} [options]
 *   attempts 为总尝试次数（含第一次）；maxElapsedMs 为从第一次尝试起的总时间预算，
 *   下一次等待会超出预算时不再重试
 */
function sqliteBusyRetry({
  attempts = 5,
  baseDelayMs = 25,
  maxDelayMs = 400,
  maxElapsedMs = 2_000,
  sleep = defaultSleep,
  random = Math.random,
  now = Date.now,
  onRetry = () => {},
} = {}) {
  return async function sqliteBusyRetryMiddleware(params, next) {
    if (
      params.runInTransaction ||
      !params.model ||
      !RETRYABLE_ACTIONS.has(params.action)
    )
      return next(params);
    const startedAt = now();
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await next(params);
      } catch (error) {
        if (attempt >= attempts || !isSqliteBusyError(error)) throw error;
        const delayMs =
          Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1)) +
          Math.floor(random() * baseDelayMs);
        if (now() - startedAt + delayMs > maxElapsedMs) throw error;
        onRetry({
          model: params.model,
          action: params.action,
          attempt,
          delayMs,
        });
        await sleep(delayMs);
      }
    }
  };
}

/**
 * 在 SQLite 数据源的客户端上安装重试中间件；其他数据库不安装（例如 Postgres 上的
 * 查询超时可能意味着语句已在服务端执行，重试非幂等写入并不安全）。
 * @returns {boolean} 是否安装了
 */
function installSqliteBusyRetry(prisma, options) {
  if (prisma?._activeProvider !== "sqlite" || typeof prisma.$use !== "function")
    return false;
  prisma.$use(sqliteBusyRetry(options));
  return true;
}

module.exports = {
  isSqliteBusyError,
  sqliteBusyRetry,
  installSqliteBusyRetry,
};
