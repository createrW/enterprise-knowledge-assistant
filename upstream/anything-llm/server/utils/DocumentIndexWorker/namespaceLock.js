/**
 * 向量数据库的进程内、按 namespace 划分的写锁。
 *
 * 对 namespace 的每次写入（追加、删除、列变更）都通过
 * `withNamespaceLock` 执行，无论调用方是谁：后台索引 worker、
 * 同步嵌入（聊天附件、浏览器扩展）还是文档移除。
 * 因此对同一 namespace 的写入不会竞争，而对不同 namespace 的写入，
 * 以及所有嵌入调用（发生在锁之外），
 * 仍可并发运行。
 */

/** @type {Map<string, Promise<void>>} namespace -> 其队列的尾部 */
const tails = new Map();

class NamespaceLockTimeoutError extends Error {
  constructor(namespace, ms) {
    super(
      `Timed out after ${Math.round(ms / 1000)}s waiting for the vector store lock of ${namespace}.`
    );
    this.name = "NamespaceLockTimeoutError";
  }
}

function defaultTimeoutMs() {
  const value = Number(process.env.VECTOR_NAMESPACE_LOCK_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 120_000;
}

/**
 * 等该 `namespace` 之前的所有写入者都完成后，再运行 `fn`。
 * 等待超过 `timeoutMs` 时放弃并抛出 NamespaceLockTimeoutError（调用方按可重试失败处理），
 * 不会阻塞排在它后面的写入者。
 * @template T
 * @param {string} namespace
 * @param {() => Promise<T>} fn
 * @param {{timeoutMs?: number}} [options]
 * @returns {Promise<T>}
 */
async function withNamespaceLock(
  namespace,
  fn,
  { timeoutMs = defaultTimeoutMs() } = {}
) {
  const key = String(namespace);
  const previous = tails.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => (release = resolve));
  const tail = previous.then(() => current);
  tails.set(key, tail);

  let timer = null;
  const acquired = await Promise.race([
    previous.then(() => true),
    new Promise(
      (resolve) => (timer = setTimeout(() => resolve(false), timeoutMs))
    ),
  ]);
  clearTimeout(timer);
  if (!acquired) {
    // 放弃自己的位置：后来者只需等到前面的写入者完成。尾部要保留到那时，
    // 否则后来者会和仍在写入的前一个写入者同时运行。
    release();
    tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    throw new NamespaceLockTimeoutError(key, timeoutMs);
  }
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

module.exports = { withNamespaceLock, NamespaceLockTimeoutError };
