const prisma = require(".");

/**
 * 运行先读后写的交互式事务，从第一条语句起就持有 SQLite 的写锁，
 * 类似 `BEGIN IMMEDIATE`。
 *
 * Prisma 以 DEFERRED 方式开启 SQLite 事务：第一次读取获得共享锁，
 * 之后第一次写入再尝试升级。若此时另一个连接正在提交写入，
 * 双方会互相等待，直到查询超时。先获取写锁（一条空操作的 UPDATE）
 * 可使事务在等待期间不持有共享锁，
 * 因此并发写入者只会排队等待。
 * @template T
 * @param {(tx: import("@prisma/client").Prisma.TransactionClient) => Promise<T>} fn
 * @param {{maxWait?: number, timeout?: number, client?: import("@prisma/client").PrismaClient}} [options]
 *   client 默认是共享的 PrismaClient；测试可以传入连到临时库的客户端
 * @returns {Promise<T>}
 */
async function writeTransaction(fn, options = {}) {
  const { client = prisma, ...transactionOptions } = options;
  return client.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(
        "UPDATE document_index_jobs SET id = id WHERE 0"
      );
      return fn(tx);
    },
    { maxWait: 10_000, timeout: 20_000, ...transactionOptions }
  );
}

module.exports = { writeTransaction };
