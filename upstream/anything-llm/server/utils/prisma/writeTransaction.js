const prisma = require(".");

/**
 * Run a read-then-write interactive transaction holding SQLite's write lock from
 * its first statement, like `BEGIN IMMEDIATE`.
 *
 * Prisma opens SQLite transactions as DEFERRED: the first read takes a shared lock
 * and the first write later tries to upgrade it. If another connection is
 * committing a write at that moment, each waits for the other until the query
 * times out. Taking the write lock first (a no-op UPDATE) means the transaction
 * never holds a shared lock while waiting, so concurrent writers simply queue up.
 * @template T
 * @param {(tx: import("@prisma/client").Prisma.TransactionClient) => Promise<T>} fn
 * @param {{maxWait?: number, timeout?: number}} [options]
 * @returns {Promise<T>}
 */
async function writeTransaction(fn, options = {}) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(
        "UPDATE document_index_jobs SET id = id WHERE 0"
      );
      return fn(tx);
    },
    { maxWait: 10_000, timeout: 20_000, ...options }
  );
}

module.exports = { writeTransaction };
