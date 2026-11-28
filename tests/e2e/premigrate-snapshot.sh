#!/usr/bin/env bash
# 迁移前快照（U12，KTD16）：env/app/premigrate-snapshot.cjs 在临时 SQLite 库上的行为。不需要应用栈；在 devbox 中运行。
#   没有待执行的迁移时不生成快照；有待执行的迁移时生成快照（权限 600、目录 700，是完整一致的数据库副本）；
#   多次生成后只保留最近 5 份；没有数据库文件时什么也不做；快照写不进去时以非零码退出（入口脚本据此不迁移）。
# 用法：tests/e2e/premigrate-snapshot.sh
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
if [ "${CKB_IN_DEVBOX:-0}" != 1 ]; then
  exec "$REPO_DIR/env/bin/dx" env CKB_IN_DEVBOX=1 bash /workspace/tests/e2e/premigrate-snapshot.sh </dev/null
fi

SERVER=/workspace/upstream/anything-llm/server
SCRIPT=/workspace/env/app/premigrate-snapshot.cjs
WORK="$(mktemp -d)"
trap 'chmod -R u+rwx "${WORK:?}" 2>/dev/null || true; rm -rf "${WORK:?}"' EXIT
failures=0
check() {
  local label="$1"
  shift
  if "$@"; then
    echo "  ✔ $label"
  else
    echo "  ✖ $label"
    failures=$((failures + 1))
  fi
}
snapshot() { (cd "$SERVER" && STORAGE_DIR="$WORK/storage" node "$SCRIPT" "$1") 2>>"$WORK/snapshot.log"; }
count_snapshots() { find "$WORK/storage/backups" -maxdepth 1 -name 'pre-migrate-*.db' 2>/dev/null | wc -l | tr -d ' '; }
mode_of() { stat -c '%a' "$1"; }

echo "准备：在临时目录按当前迁移建库"
mkdir -p "$WORK/storage" "$WORK/prisma"
cp -r "$SERVER/prisma/migrations" "$WORK/prisma/"
sed "s#file:../storage/anythingllm.db#file:$WORK/storage/anythingllm.db#" "$SERVER/prisma/schema.prisma" >"$WORK/prisma/schema.prisma"
(cd "$SERVER" && npx prisma migrate deploy --schema "$WORK/prisma/schema.prisma" >"$WORK/migrate.log" 2>&1)
REAL_MIGRATIONS="$WORK/prisma/migrations"
FUTURE_MIGRATIONS="$WORK/future-migrations"
cp -r "$REAL_MIGRATIONS" "$FUTURE_MIGRATIONS"
mkdir -p "$FUTURE_MIGRATIONS/20991231000000_future_change"

echo "1. 没有待执行的迁移：不生成快照"
snapshot "$REAL_MIGRATIONS"
check "没有快照目录" test ! -e "$WORK/storage/backups"

echo "2. 有待执行的迁移：生成快照"
snapshot "$FUTURE_MIGRATIONS"
check "生成了 1 份快照" test "$(count_snapshots)" = 1
first="$(find "$WORK/storage/backups" -maxdepth 1 -name 'pre-migrate-*.db' | sort | head -1)"
check "快照文件权限为 600（实际 $(mode_of "$first")）" test "$(mode_of "$first")" = 600
check "快照目录权限为 700（实际 $(mode_of "$WORK/storage/backups")）" test "$(mode_of "$WORK/storage/backups")" = 700
check "文件名带最近一次已应用的迁移" grep -q "$(basename "$(find "$REAL_MIGRATIONS" -mindepth 1 -maxdepth 1 -type d | sort | tail -1)")" <<<"$first"
check "快照通过完整性检查" test "$(sqlite3 "$first" 'PRAGMA integrity_check;')" = ok
check "快照中的迁移记录与原库一致" test "$(sqlite3 "$first" 'SELECT count(*) FROM _prisma_migrations')" = "$(sqlite3 "$WORK/storage/anythingllm.db" 'SELECT count(*) FROM _prisma_migrations')"

echo "3. 再生成 6 次：只保留最近 5 份，最老的被删除"
for _ in 1 2 3 4 5 6; do snapshot "$FUTURE_MIGRATIONS"; done
check "保留 5 份（实际 $(count_snapshots)）" test "$(count_snapshots)" = 5
check "最早的那一份已被删除" test ! -e "$first"

echo "4. 没有数据库文件（全新安装）：什么也不做"
mkdir -p "$WORK/fresh"
(cd "$SERVER" && STORAGE_DIR="$WORK/fresh" node "$SCRIPT" "$FUTURE_MIGRATIONS") 2>>"$WORK/snapshot.log"
check "没有生成快照目录" test ! -e "$WORK/fresh/backups"

echo "5. 快照写不进去：以非零码退出"
# 快照目录的位置被一个普通文件占用（脚本会把目录权限改回 700，改权限不能制造写入失败）
mv "$WORK/storage/backups" "$WORK/storage/backups.keep"
printf 'not a directory\n' >"$WORK/storage/backups"
code=0
snapshot "$FUTURE_MIGRATIONS" || code=$?
rm -f "$WORK/storage/backups"
mv "$WORK/storage/backups.keep" "$WORK/storage/backups"
check "退出码非零（实际 ${code}）" test "$code" != 0
check "日志说明不执行迁移" grep -q "快照失败，不执行迁移" "$WORK/snapshot.log"

if [ "$failures" -gt 0 ]; then
  echo "迁移前快照测试：${failures} 项失败" >&2
  sed 's/^/  /' "$WORK/snapshot.log" >&2
  exit 1
fi
echo "迁移前快照测试：全部通过"
