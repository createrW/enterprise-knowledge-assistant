/**
 * In-process, per-namespace write lock for the vector database.
 *
 * Every write to a namespace (append, delete, column change) runs through
 * `withNamespaceLock`, whoever the caller is: the background index worker,
 * synchronous embeds (chat attachments, browser extension) or document removal.
 * Writes to the same namespace therefore never race, while writes to different
 * namespaces and all embedding calls (which happen outside the lock) still run
 * concurrently.
 */

/** @type {Map<string, Promise<void>>} namespace -> tail of its queue */
const tails = new Map();

/**
 * Run `fn` once every earlier writer of `namespace` has finished.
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
