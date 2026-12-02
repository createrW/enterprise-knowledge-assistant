#!/usr/bin/env bash
# 备份与恢复（U12，KTD16，Covers AE8）：
#   1. 备份后清空应用卷并恢复：文档、聊天、工具调用记录都在，工具凭证可解密，就绪检查为 200；
#      备份文件权限 600、目录 700。
#   2. 用另一套密钥恢复：在停止应用之前报告密钥指纹不一致并以 3 退出，应用与应用卷都未被改动。
#   3. 用另一套密钥恢复并显式确认接受「凭证将无法解密」：恢复完成，凭证全部无法解密，
#      alice 的工具调用没有以 alice 的凭证到达 mock MCP；换回原来的密钥再恢复，凭证恢复可用。
#   4. 没有完成标记（备份被中断）或归档被改动的备份：恢复拒绝使用，以 2 退出，应用未被改动。
#   5. 有待执行的迁移时启动：应用卷 backups/ 下出现迁移前快照（600，目录 700），迁移完成后应用就绪。
# 用法：tests/e2e/backup-restore.sh   （需要应用栈已启动并播种：env/bin/app-up 与 env/bin/seed；约 3 分钟）
# 无论成败，结束时都会放回 env/app.env，并删除本测试创建的备份与回滚目录。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
export CKB_STACK="${CKB_STACK:-test}"
# shellcheck source=env/bin/_ckb_env.sh
source env/bin/_ckb_env.sh
ckb_require_vm
ckb_require_destructive_stack
ckb_lock
ckb_check_ckb_env "$CKB_CKB_ENV_FILE"
set -a
# shellcheck source=/dev/null
source "$CKB_CKB_ENV_FILE"
set +a
export CKB_BASE_URL="${CKB_BASE_URL:-http://anythingllm:3001}"
export CKB_MOCK_MCP_URL="${CKB_MOCK_MCP_URL:-http://mock-mcp:8090}"
export CKB_DX_PASSENV="CKB_STACK CKB_BASE_URL CKB_MOCK_MCP_URL CKB_MOCK_TEST_TOKEN CKB_ADMIN_USERNAME CKB_ADMIN_PASSWORD CKB_ALICE_PASSWORD CKB_BOB_PASSWORD CKB_MCP_TOKEN_ALICE CKB_MCP_TOKEN_BOB"

APP="$CKB_APP_CONTAINER"
WORK=".research/_work/${CKB_PREFIX}-backup-restore"
mkdir -p "$WORK"
chmod 700 "$WORK"
STATE="$WORK/state.json"
ENV_KEEP="$WORK/app.env.keep"
FAKE_INCOMPLETE="ckb-backup-20000101T000001Z"
FAKE_TAMPERED="ckb-backup-20000101T000002Z"
created_backups=()
failures=0

phase() { env/bin/dx node tests/e2e/lib/backup-phase.mjs "$@" </dev/null; }
kv() { grep -m1 "^$1=" <<<"$2" | cut -d= -f2-; }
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
started_at() { docker inspect --format '{{.State.StartedAt}}' "$APP"; }
db_sha() { ckb_oneoff -v "$CKB_APP_VOLUME:/data:ro" "$CKB_DEVBOX_IMAGE" sha256sum /data/anythingllm.db | cut -d' ' -f1; }
run_restore() {
  restore_out="$WORK/restore.log"
  restore_code=0
  env/bin/restore "$@" >"$restore_out" 2>&1 </dev/null || restore_code=$?
}
verify_report() { grep -m1 '^恢复后的校验：' "$restore_out" | sed 's/^恢复后的校验：//'; }
# 从标准输入的 JSON 中按键路径取值：report_field credentials undecryptable
report_field() { python3 -c $'import json, sys\nd = json.loads(sys.stdin.read())\nfor key in sys.argv[1:]:\n    d = d[key]\nprint(d)' "$@"; }
no_secrets_file() { ckb_oneoff -v "$CKB_BACKUP_VOLUME:/backups:ro" "$CKB_DEVBOX_IMAGE" test ! -e "/backups/$1/secrets.env"; }

cleanup() {
  local code=$?
  set +e
  if [ -f "$ENV_KEEP" ] && ! cmp -s "$ENV_KEEP" "$CKB_APP_ENV_FILE"; then
    echo "放回原来的 ${CKB_APP_ENV_FILE} 并重启应用..."
    cp "$ENV_KEEP" "$CKB_APP_ENV_FILE"
    docker restart "$APP" >/dev/null
    ckb_wait_app_ready 180 || echo "应用在 180 秒内没有就绪" >&2
  fi
  rm -f "$ENV_KEEP"
  ckb_oneoff -v "$CKB_BACKUP_VOLUME:/backups" -v "$CKB_APP_VOLUME:/data" "$CKB_DEVBOX_IMAGE" bash -s -- \
    "$FAKE_INCOMPLETE" "$FAKE_TAMPERED" ${created_backups[@]+"${created_backups[@]}"} <<'INNER' || true
for id in "$@"; do
  case "$id" in ckb-backup-*) rm -rf -- "/backups/$id" ;; esac
done
if [ -d /data/.ckb-rollback ]; then
  for rb in /data/.ckb-rollback/rollback-* /data/.ckb-rollback/failed-*; do
    if [ -e "$rb" ]; then rm -rf -- "$rb"; fi
  done
fi
INNER
  exit "$code"
}
trap cleanup EXIT

if ! ckb_wait_app_ready 180; then
  echo "AnythingLLM 未就绪：先运行 env/bin/app-up 与 env/bin/seed" >&2
  exit 1
fi
cp "$CKB_APP_ENV_FILE" "$ENV_KEEP"
chmod 600 "$ENV_KEEP"

echo "1. 备份后清空应用卷并恢复"
before="$(phase snapshot "/workspace/$STATE")"
echo "  备份前：研发部文档 $(kv documents_rd "$before") 份、财务部 $(kv documents_finance "$before") 份，alice 的聊天 $(kv alice_rd_chats "$before") 条，工具调用记录 $(kv tool_call_logs "$before") 条"
backup_out="$(env/bin/backup </dev/null 2>&1)"
backup_id="$(grep -o 'ckb-backup-[0-9]\{8\}T[0-9]\{6\}Z' <<<"$backup_out" | tail -1)"
created_backups+=("$backup_id")
check "备份完成（${backup_id}）" test -n "$backup_id"
perms="$(ckb_oneoff -v "$CKB_BACKUP_VOLUME:/backups:ro" "$CKB_DEVBOX_IMAGE" bash -c \
  "stat -c '%a' /backups/$backup_id; find /backups/$backup_id -type f -exec stat -c '%a' {} + | sort -u | tr '\n' ' '")"
check "备份目录权限 700（实际 $(head -1 <<<"$perms")）" test "$(head -1 <<<"$perms")" = 700
check "备份文件权限都是 600（实际 $(tail -1 <<<"$perms")）" test "$(tail -1 <<<"$perms" | tr -d ' ')" = 600
check "默认不含密钥文件" no_secrets_file "$backup_id"
docker stop "$APP" >/dev/null
ckb_oneoff -v "$CKB_APP_VOLUME:/data" "$CKB_DEVBOX_IMAGE" bash -c 'find /data -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +'
check "应用卷已清空" test "$(ckb_oneoff -v "$CKB_APP_VOLUME:/data:ro" "$CKB_DEVBOX_IMAGE" bash -c 'ls -A /data | wc -l' | tr -d ' ')" = 0
run_restore "$backup_id"
check "恢复退出码 0（实际 ${restore_code}）" test "$restore_code" = 0
report="$(verify_report)"
check "恢复后的校验全部通过" test "$(report_field ok <<<"$report")" = True
check "凭证全部可解密" test "$(report_field credentials undecryptable <<<"$report")" = 0
check "就绪检查为 200" curl -fsS --max-time 5 -o /dev/null "$CKB_APP_HOST_URL/api/ready"
after="$(phase verify "/workspace/$STATE" 2>&1)" || true
check "文档、聊天、工具调用记录都在，提问带引用（$(kv problems "$after") 个问题）" test "$(kv problems "$after")" = 0

echo "2. 用另一套密钥恢复：报告指纹不一致，以 3 退出，应用未被改动"
python3 - "$CKB_APP_ENV_FILE" <<'PY'
import re, secrets, sys
path = sys.argv[1]
text = open(path, encoding="utf-8").read()
for key in ("SIG_KEY", "SIG_SALT"):
    text, n = re.subn(rf'^{key}=.*$', f'{key}="{secrets.token_hex(32)}"', text, flags=re.M)
    if n != 1:
        sys.exit(f"app.env 中没有唯一的 {key}")
open(path, "w", encoding="utf-8").write(text)
PY
start_before="$(started_at)"
sha_before="$(db_sha)"
run_restore "$backup_id"
check "以 3 退出（实际 ${restore_code}）" test "$restore_code" = 3
check "输出写明不一致的密钥" grep -q "SIG_KEY,SIG_SALT" "$restore_out"
check "应用没有被停止或重启" test "$(started_at)" = "$start_before"
check "应用卷的数据库未被改动" test "$(db_sha)" = "$sha_before"

echo "3. 用另一套密钥恢复并显式接受凭证无法解密"
run_restore "$backup_id" --accept-undecryptable-credentials
check "恢复退出码 0（实际 ${restore_code}）" test "$restore_code" = 0
report="$(verify_report)"
check "校验通过，并说明凭证需要重新填写" grep -q "credentials_note" <<<"$report"
check "凭证全部无法解密（$(report_field credentials <<<"$report")）" test "$(report_field credentials decryptable <<<"$report")" = 0
calls="$(phase tool-call)"
check "alice 的工具调用没有以 alice 的凭证到达 mock MCP（$(kv alice_credential_calls "$calls") 次）" test "$(kv alice_credential_calls "$calls")" = 0
cp "$ENV_KEEP" "$CKB_APP_ENV_FILE"
docker restart "$APP" >/dev/null
ckb_wait_app_ready 180
run_restore "$backup_id"
report="$(verify_report)"
check "换回原来的密钥再恢复：退出码 0（实际 ${restore_code}）" test "$restore_code" = 0
check "换回原来的密钥再恢复：凭证全部可解密" test "$(report_field credentials undecryptable <<<"$report")" = 0
calls="$(phase tool-call)"
check "alice 的工具调用以 alice 的凭证到达 mock MCP（$(kv alice_credential_calls "$calls") 次）" test "$(kv alice_credential_calls "$calls")" -ge 1

echo "4. 没有完成标记或归档被改动的备份：拒绝恢复，以 2 退出"
ckb_oneoff -v "$CKB_BACKUP_VOLUME:/backups" "$CKB_DEVBOX_IMAGE" bash -s -- "$backup_id" "$FAKE_INCOMPLETE" "$FAKE_TAMPERED" <<'INNER'
set -euo pipefail
cp -a "/backups/$1" "/backups/$2"
rm -f "/backups/$2/COMPLETE"
cp -a "/backups/$1" "/backups/$3"
printf 'x' >>"/backups/$3/storage.tar.gz"
INNER
start_before="$(started_at)"
run_restore "$FAKE_INCOMPLETE"
check "没有完成标记：以 2 退出（实际 ${restore_code}）" test "$restore_code" = 2
check "说明备份可能被中断" grep -q "没有完成标记" "$restore_out"
run_restore "$FAKE_TAMPERED"
check "归档被改动：以 2 退出（实际 ${restore_code}）" test "$restore_code" = 2
check "说明哈希不一致" grep -q "哈希不一致" "$restore_out"
check "应用没有被停止或重启" test "$(started_at)" = "$start_before"
listing="$(env/bin/restore --list </dev/null 2>&1)"
check "列表中把没有完成标记的备份标出来" grep -q "${FAKE_INCOMPLETE}  没有完成标记" <<<"$listing"

echo "5. 有待执行的迁移时启动：先生成迁移前快照"
docker stop "$APP" >/dev/null
# 容器内的脚本先放进变量：老版本 bash 在 $( ) 里解析 heredoc 时会被 case 模式的右括号提前截断
read -r -d '' drop_latest_migration <<'INNER' || true
set -euo pipefail
db=/data/anythingllm.db
# 模拟一个旧版本的库：撤掉 instance_leases 这次迁移（N1 修复）。
# 不挑"最新那次"——后面可能还有别的迁移（本轮新增了两个 ADD COLUMN），SQLite 的
# ADD COLUMN 不能简单撤销，所以改为钉死在 instance_leases 这个已知"只新建一张表"的
# 迁移上，不管它是不是当前最新。保留它之后的迁移记录不动：env/app/premigrate-snapshot.cjs
# 按 `_prisma_migrations` 里 finished_at 非空的记录算"已应用"，取其中字典序最大的一条
# 作为快照文件名里的 latest（applied.at(-1)），不要求"已应用"集合是连续前缀；
# 迁移目录里存在但不在已应用集合里的才算"待执行"。因此只要 instance_leases 的记录被删、
# 其余记录原样保留，快照命名用的 latest 与这里算出的 latest_before 必然一致（已在隔离
# 环境里验证：deploy 会只补回 instance_leases 这一条，不影响它之后两个迁移已经生效的列）。
target="$(sqlite3 "$db" "SELECT migration_name FROM _prisma_migrations WHERE migration_name LIKE '%_instance_leases' LIMIT 1")"
if [ -z "$target" ]; then
  echo "没有找到 instance_leases 这次迁移的记录，需要更新本测试" >&2
  exit 1
fi
sqlite3 "$db" "DROP TABLE instance_leases; DELETE FROM _prisma_migrations WHERE migration_name = '${target}';"
sqlite3 "$db" "SELECT migration_name FROM _prisma_migrations ORDER BY migration_name DESC LIMIT 1"
INNER
latest_before="$(ckb_oneoff -v "$CKB_APP_VOLUME:/data" "$CKB_DEVBOX_IMAGE" bash -c "$drop_latest_migration")"
docker start "$APP" >/dev/null
check "迁移完成后应用就绪" ckb_wait_app_ready 180
snapshots="$(ckb_oneoff -v "$CKB_APP_VOLUME:/data:ro" "$CKB_DEVBOX_IMAGE" bash -c \
  "stat -c '%a' /data/backups; ls /data/backups | grep -c 'pre-migrate-.*-${latest_before}\.db'; stat -c '%a' /data/backups/pre-migrate-*.db | sort -u | tr '\n' ' '")"
check "生成了迁移前快照，名称带迁移前最近一次的迁移（${latest_before}）" test "$(sed -n 2p <<<"$snapshots")" -ge 1
check "快照目录权限 700（实际 $(sed -n 1p <<<"$snapshots")）" test "$(sed -n 1p <<<"$snapshots")" = 700
check "快照文件权限 600（实际 $(sed -n 3p <<<"$snapshots")）" test "$(sed -n 3p <<<"$snapshots" | tr -d ' ')" = 600
check "迁移已重新应用" test "$(ckb_oneoff -v "$CKB_APP_VOLUME:/data:ro" "$CKB_DEVBOX_IMAGE" bash -c "cp /data/anythingllm.db* /tmp/ && sqlite3 /tmp/anythingllm.db \"SELECT count(*) FROM sqlite_master WHERE name = 'instance_leases'\"")" = 1

if [ "$failures" -gt 0 ]; then
  echo "备份与恢复测试：${failures} 项失败" >&2
  echo "最近一次恢复的输出：" >&2
  sed 's/^/  /' "$restore_out" >&2
  exit 1
fi
echo "备份与恢复测试：全部通过"
