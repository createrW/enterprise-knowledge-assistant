const { PrismaClient } = require("@prisma/client");
const { installSqliteBusyRetry } = require("./sqliteBusyRetry");

// npx prisma introspect
// npx prisma generate
// npx prisma migrate dev --name init -> ensures that db is in sync with schema
// npx prisma migrate reset -> resets the db

const logLevels = ["error", "info", "warn"]; // add "query" to debug query logs
const prisma = new PrismaClient({
  log: logLevels,
});
// SQLite 上先读后写的隐式事务在并发写入时会因锁升级冲突立即失败：
// 事务之外的写操作遇到这种失败时做有界重试（见 sqliteBusyRetry.js）
installSqliteBusyRetry(prisma, {
  // 重试计入指标（ckb_db_busy_retries_total），并写一条警告：Prisma 自己会为失败的那次尝试
  // 打一行 prisma:error，紧跟的这条说明它是锁冲突、已在重试（同一个 request_id）
  onRetry: ({ model, action, attempt, delayMs }) => {
    require("../observability/metrics").recordDbBusyRetry({ model, action });
    console.warn(
      `[db] SQLite lock conflict on ${model}.${action}, retry ${attempt} in ${delayMs}ms`
    );
  },
});

if (typeof prisma.$queryRawUnsafe === "function") {
  Promise.resolve()
    .then(() => prisma.$queryRawUnsafe("PRAGMA journal_mode = WAL"))
    .then(() => prisma.$queryRawUnsafe("PRAGMA synchronous = NORMAL"))
    .then(() => prisma.$queryRawUnsafe("PRAGMA busy_timeout = 5000"))
    .catch((err) => {
      console.warn(
        "[db] Failed to apply SQLite WAL pragmas:",
        err?.message || err
      );
    });
}

module.exports = prisma;
