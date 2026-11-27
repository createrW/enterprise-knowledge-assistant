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

/**
 * 等该 `namespace` 之前的所有写入者都完成后，再运行 `fn`。
 * @template T
 * @param {string} namespace
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withNamespaceLock(namespace, fn) {
  const key = String(namespace);
  const previous = tails.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => (release = resolve));
  const tail = previous.then(() => current);
  tails.set(key, tail);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

module.exports = { withNamespaceLock };
