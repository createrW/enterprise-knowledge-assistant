// 迁移前快照（KTD16）：入口脚本在 prisma migrate deploy 之前调用。有待执行的迁移时，先用 SQLite 的
// VACUUM INTO 生成一份数据库快照（即使有其他进程误连同一个库，结果也是一致的），保留最近 5 份。
// 没有数据库（全新安装）或没有待执行的迁移时什么也不做。快照失败时以非零码退出：入口脚本据此不执行迁移。
//
// 用法：node premigrate-snapshot.cjs [迁移目录]   （在 /app/server 下运行，以便找到 @prisma/client）
// 环境：STORAGE_DIR（必需）；CKB_SNAPSHOT_KEEP（保留份数，默认 5）
// 快照位于 $STORAGE_DIR/backups/pre-migrate-<UTC 时间>-<最近一次已应用的迁移>.db，权限 600，目录 700。
const fs = require("fs");
const path = require("path");

const KEEP = Math.max(1, Number(process.env.CKB_SNAPSHOT_KEEP) || 5);
const PREFIX = "pre-migrate-";

function log(text) {
  process.stderr.write(`[premigrate-snapshot] ${text}\n`);
}

function migrationNames(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

async function appliedMigrations(prisma) {
  try {
    const rows = await prisma.$queryRawUnsafe(
      "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"
    );
    return rows.map((row) => row.migration_name).sort();
  } catch (error) {
    // 有数据库文件但还没有迁移记录表：所有迁移都待执行
    if (/no such table/i.test(error.message)) return [];
    throw error;
  }
}

function timestamp(now = new Date()) {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.(\d{3})Z$/, "$1Z");
}

function prune(dir) {
  const snapshots = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(PREFIX) && name.endsWith(".db"))
    .sort();
  const removed = snapshots.slice(0, Math.max(0, snapshots.length - KEEP));
  for (const name of removed) fs.unlinkSync(path.join(dir, name));
  return removed;
}

async function main() {
  process.umask(0o077);
  const storage = process.env.STORAGE_DIR;
  if (!storage) throw new Error("STORAGE_DIR 未设置");
  const dbPath = path.join(storage, "anythingllm.db");
  if (!fs.existsSync(dbPath)) {
    log("没有数据库文件（全新安装），不需要快照");
    return;
  }
  const migrationsDir = path.resolve(
    process.argv[2] || path.join(process.cwd(), "prisma", "migrations")
  );
  const expected = migrationNames(migrationsDir);

  const { PrismaClient } = require(
    require.resolve("@prisma/client", { paths: [process.cwd()] })
  );
  const prisma = new PrismaClient({
    datasources: { db: { url: `file:${dbPath}` } },
  });
  try {
    const applied = await appliedMigrations(prisma);
    const pending = expected.filter((name) => !applied.includes(name));
    if (pending.length === 0) {
      log("没有待执行的迁移，不需要快照");
      return;
    }
    const dir = path.join(storage, "backups");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const latest = applied.at(-1) || "none";
    let target = path.join(dir, `${PREFIX}${timestamp()}-${latest}.db`);
    for (let n = 1; fs.existsSync(target); n += 1)
      target = path.join(dir, `${PREFIX}${timestamp()}-${latest}-${n}.db`);
    // VACUUM INTO 生成完整、一致的副本；路径中的单引号按 SQL 规则转义
    await prisma.$executeRawUnsafe(
      `VACUUM INTO '${target.replace(/'/g, "''")}'`
    );
    fs.chmodSync(target, 0o600);
    const removed = prune(dir);
    log(
      `待执行的迁移 ${pending.length} 个（${pending.join(", ")}）：已生成快照 ${path.basename(target)}` +
        (removed.length ? `，删除最老的 ${removed.length} 份` : "")
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  log(`快照失败，不执行迁移：${error.message}`);
  process.exit(1);
});
