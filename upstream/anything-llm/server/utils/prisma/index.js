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
installSqliteBusyRetry(prisma);

module.exports = prisma;
