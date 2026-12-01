#!/usr/bin/env bash
# 单实例租约（U11，KTD15，Covers AE7）：
#   1. 在同一个存储卷上启动第二个实例：它等待约一个租约周期后以退出码 75 退出，日志带持有者的实例 ID、
#      主机名与最后心跳；其间第一个实例的就绪检查一直为 200，也没有失去租约。
#   2. 持有者崩溃（docker kill，来不及释放租约）：再次启动后，新进程等旧租约过期再取得，日志记下接管，
#      随后就绪检查恢复为 200。
# 用法：tests/e2e/lease-conflict.sh   （需要应用栈已启动：env/bin/app-up；约 3 到 4 分钟）
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
export CKB_STACK="${CKB_STACK:-test}"
# shellcheck source=env/bin/_ckb_env.sh
source env/bin/_ckb_env.sh
ckb_require_vm
ckb_require_destructive_stack
ckb_lock

APP="$CKB_APP_CONTAINER"
PROBE="${CKB_PREFIX}-lease-probe"
cleanup() { docker rm -f "$PROBE" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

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
between() { [ "$1" -ge "$2" ] && [ "$1" -le "$3" ]; }
differs() { [ -n "$1" ] && [ "$1" != "$2" ]; }
lacks() { ! grep -qF "$1" <<<"$2"; }
# 以空格分隔的状态码全部为 200（且至少有一个）
all_200() { [ -n "${1// /}" ] && [ -z "$(tr ' ' '\n' <<<"$1" | grep -v '^$' | grep -v '^200$' || true)" ]; }
# 先取完整日志再匹配：在 pipefail 下把长输出用管道交给 grep -q，grep 匹配后提前退出，
# docker logs 收到 SIGPIPE，整条管道被判为失败（即使已经匹配到）
app_logs_have() {
  local logs
  logs="$(docker logs "$APP" 2>&1)"
  grep -qF "$1" <<<"$logs"
}
app_logs_lack() { ! app_logs_have "$1"; }
ready_status() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$CKB_APP_HOST_URL/api/ready" || true; }
# 当前持有者的实例 ID：取自应用日志中最近一次“acquired the instance lease as <id>”
holder_id_of() { docker logs "$APP" 2>&1 | grep -o 'acquired the instance lease as [0-9a-f-]*' | tail -1 | awk '{ print $NF }'; }

if ! ckb_wait_app_ready 180; then
  echo "AnythingLLM 未就绪：先运行 env/bin/app-up" >&2
  exit 1
fi
holder_id="$(holder_id_of)"
holder_host="$(docker inspect --format '{{.Config.Hostname}}' "$APP")"
if [ -z "$holder_id" ]; then
  echo "应用日志中没有租约记录（应用是否为 U11 之后的版本？）" >&2
  exit 1
fi
image="$(docker inspect --format '{{.Config.Image}}' "$APP")"
volume="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/server/storage"}}{{.Name}}{{end}}{{end}}' "$APP")"
user="$(docker inspect --format '{{.Config.User}}' "$APP")"
echo "持有者：${holder_id}（${holder_host}），存储卷 $volume"

echo "1. 在同一个存储卷上启动第二个实例"
SECONDS=0
docker run -d --name "$PROBE" --network "$CKB_NET_NAME" --init --user "$user" \
  --security-opt no-new-privileges:true \
  -e STORAGE_DIR=/app/server/storage -e LOG_FORMAT=json \
  -v "$volume:/app/server/storage" \
  -v "$CKB_APP_ENV_FILE:/app/server/.env:ro" \
  -v "$REPO_DIR/env/app:/app/ckb:ro" \
  --entrypoint /bin/bash "$image" /app/ckb/entrypoint.sh >/dev/null
statuses=""
while [ "$(docker inspect --format '{{.State.Running}}' "$PROBE")" = true ] && [ "$SECONDS" -lt 150 ]; do
  statuses="$statuses $(ready_status)"
  sleep 5
done
probe_code="$(docker wait "$PROBE")"
waited=$SECONDS
probe_logs="$(docker logs "$PROBE" 2>&1)"
check "第二个实例以 75 退出（实际 ${probe_code}）" [ "$probe_code" = 75 ]
check "等待了约一个租约周期（${waited}s，60 到 150 秒之间）" between "$waited" 60 150
check "日志带持有者的实例 ID 与主机名" grep -q "held by instance $holder_id on $holder_host" <<<"$probe_logs"
check "日志带持有者的最后心跳" grep -q "last heartbeat" <<<"$probe_logs"
check "日志说明以 75 退出、没有开始服务" grep -q "exiting with code 75 without serving requests" <<<"$probe_logs"
check "第二个实例没有开始监听" lacks "Primary server in" "$probe_logs"
check "其间第一个实例的就绪检查一直为 200（${statuses# }）" all_200 "$statuses"
check "第一个实例仍持有租约（就绪检查 200）" [ "$(ready_status)" = 200 ]
check "第一个实例没有失去租约" app_logs_lack "lost the instance lease"
docker rm -f "$PROBE" >/dev/null

echo "2. 持有者崩溃（docker kill）后再次启动：等旧租约过期后取得"
docker kill "$APP" >/dev/null
SECONDS=0
docker start "$APP" >/dev/null
if ckb_wait_app_ready 180; then
  took=$SECONDS
  new_id="$(holder_id_of)"
  check "重新就绪（${took}s）" true
  check "新进程的实例 ID 与崩溃前不同" differs "$new_id" "$holder_id"
  check "日志记下接管了过期的租约（原持有者 ${holder_id}）" app_logs_have "took over an expired instance lease from instance $holder_id"
  # 崩溃前最近一次续约距今不超过 20 秒，旧租约至少还剩 40 秒
  check "等待了旧租约的剩余时间（${took}s ≥ 30）" [ "$took" -ge 30 ]
else
  check "崩溃后 180 秒内重新就绪" false
  docker logs --tail 40 "$APP" >&2 || true
fi

if [ "$failures" -gt 0 ]; then
  echo "租约冲突测试：$failures 项失败" >&2
  exit 1
fi
echo "租约冲突测试：全部通过"
