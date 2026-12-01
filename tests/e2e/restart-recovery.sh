#!/usr/bin/env bash
# 重启恢复（U7，U11 改为优雅停止）：
#   1. 嵌入进行中 docker stop：优雅停止以 0 退出，耗时明显短于 stop_grace_period（45 秒）。
#      慢嵌入（45 秒）长于停止宽限（30 秒），这次尝试到时没有完成，留给下次启动重新入队；
#      重启后任务完成，并且没有重复或孤儿 chunk（每次尝试前按 targetDocId 清理，被打断的尝试不计入次数）。
#   2. collector 进程被杀：入口脚本停止服务端后整体退出，容器由重启策略拉起并重新就绪。
# 用法：tests/e2e/restart-recovery.sh   （需要应用栈已启动并播种：env/bin/app-up 与 env/bin/seed）
# 任何一步失败（含重启后应用未就绪），都会按状态文件清理已创建的工作区、key 与 mock 故障。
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
export CKB_MOCK_A_URL="${CKB_MOCK_A_URL:-http://mock-llm-a:8080}"
export CKB_MOCK_B_URL="${CKB_MOCK_B_URL:-http://mock-llm-b:8080}"
export CKB_DX_PASSENV="CKB_STACK CKB_BASE_URL CKB_MOCK_A_URL CKB_MOCK_B_URL CKB_MOCK_TEST_TOKEN CKB_ADMIN_USERNAME CKB_ADMIN_PASSWORD CKB_ALICE_PASSWORD CKB_BOB_PASSWORD"

mkdir -p .research/_work
STATE=".research/_work/${CKB_PREFIX}-restart-recovery-state.json"
rm -f "$STATE"
phase() { env/bin/dx node tests/e2e/lib/restart-phase.mjs "$1" "/workspace/$STATE" </dev/null; }

APP="$CKB_APP_CONTAINER"
# verify 自己负责清理；在它之前的任何失败由这里补做清理（prepare 失败时已自行回滚，状态文件不存在则跳过）
verified=0
on_exit() {
  local code=$?
  if [ "$verified" = 0 ] && [ -f "$STATE" ]; then
    echo "重启恢复未完成，清理已创建的资源..." >&2
    # 中途失败时容器可能处于停止状态（docker stop 之后）：先启动并等就绪，清理才能登录
    if [ "$(docker inspect --format '{{.State.Running}}' "$APP" 2>/dev/null)" != true ]; then
      docker start "$APP" >/dev/null 2>&1 || true
      ckb_wait_app_ready 180 || true
    fi
    phase cleanup || echo "清理失败：状态文件保留在 ${STATE}，可执行 env/bin/dx node tests/e2e/lib/restart-phase.mjs cleanup /workspace/$STATE" >&2
  fi
  exit "$code"
}
trap on_exit EXIT
phase prepare

echo "嵌入进行中停止 anythingllm 容器（docker stop）..."
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
SECONDS=0
docker stop "$APP" >/dev/null
stop_s=$SECONDS
stop_code="$(docker inspect --format '{{.State.ExitCode}}' "$APP")"
grace="$(docker inspect --format '{{.Config.StopTimeout}}' "$APP")"
stop_logs="$(docker logs --since "$since" "$APP" 2>&1)"
echo "停止耗时 ${stop_s}s，退出码 ${stop_code}（stop_grace_period ${grace}s）"
if [ "$stop_code" != 0 ]; then
  echo "期望优雅停止以 0 退出，实际 ${stop_code}；最近日志：" >&2
  tail -30 <<<"$stop_logs" >&2
  exit 1
fi
if [ "$stop_s" -ge 40 ]; then
  echo "停止耗时 ${stop_s}s，没有明显短于 stop_grace_period（${grace}s）" >&2
  exit 1
fi
for expected in "will be requeued on the next start" "released the instance lease" "[shutdown] stopped after"; do
  if ! grep -qF "$expected" <<<"$stop_logs"; then
    echo "停止日志中缺少：$expected" >&2
    tail -30 <<<"$stop_logs" >&2
    exit 1
  fi
done

echo "重新启动 anythingllm 容器..."
docker start "$APP" >/dev/null
if ! ckb_wait_app_ready 180; then
  echo "重启后 AnythingLLM 在 180 秒内未就绪，最近日志：" >&2
  docker logs --tail 60 "$APP" >&2 || true
  exit 1
fi
# 先取完整日志再匹配（见 lease-conflict.sh：pipefail 下管道里的 grep -q 会让 docker logs 收到 SIGPIPE）
restart_logs="$(docker logs --since "$since" "$APP" 2>&1)"
if ! grep -qF "Requeued 1 job(s) interrupted by a restart" <<<"$restart_logs"; then
  echo "重启后没有重新入队被打断的任务" >&2
  exit 1
fi

verified=1
phase verify

echo "collector 进程被杀：入口脚本应停止服务端后整体退出，由重启策略拉起..."
restarts="$(docker inspect --format '{{.RestartCount}}' "$APP")"
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
docker exec "$APP" sh -c 'kill -KILL "$(pgrep -f "node /app/collector/index.js" | head -1)"'
for _ in $(seq 1 90); do
  [ "$(docker inspect --format '{{.RestartCount}}' "$APP")" -gt "$restarts" ] && break
  sleep 1
done
if [ "$(docker inspect --format '{{.RestartCount}}' "$APP")" -le "$restarts" ]; then
  echo "collector 被杀后容器没有被重启策略拉起" >&2
  docker logs --since "$since" "$APP" 2>&1 | tail -30 >&2
  exit 1
fi
if ! ckb_wait_app_ready 180; then
  echo "重启策略拉起后 180 秒内未就绪" >&2
  docker logs --tail 60 "$APP" >&2 || true
  exit 1
fi
supervise_logs="$(docker logs --since "$since" "$APP" 2>&1)"
if ! grep -qF "collector 意外退出（退出码 137）" <<<"$supervise_logs"; then
  echo "入口脚本日志中没有 collector 意外退出的记录" >&2
  exit 1
fi
echo "collector 被杀后容器已由重启策略拉起并重新就绪"
